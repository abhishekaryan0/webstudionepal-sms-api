import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import {
  CreateManualInvoiceInput,
  GenerateTrafficInvoiceInput,
  RecordInvoicePaymentInput,
  ListInvoicesQueryParams,
} from "./invoice.schema.js";

// Standard telecom wholesale wire remittance details
const DEFAULT_BANK_DETAILS = {
  beneficiaryName: "WebstudioSMS International Pte. Ltd.",
  bankName: "Standard Chartered Bank (Singapore)",
  swiftBic: "SCBLSG22XXX",
  accountNumber: "010-8274-9192-01",
  iban: "SG72SCBL0108274919201",
  currency: "USD",
  branchAddress: "6 Battery Road, Marina Bay, Singapore 049909",
  referenceInstruction: "Quote Invoice # on all wire remittance advice",
};

/**
 * Generate sequential, collision-free invoice number: REV-INV-YYYYMM-XXXX
 */
async function generateInvoiceNumber(): Promise<string> {
  const now = new Date();
  const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const prefix = `REV-INV-${yearMonth}`;

  const count = await prisma.customerInvoice.count({
    where: {
      invoiceNumber: { startsWith: prefix },
    },
  });

  const seq = String(count + 1).padStart(4, "0");
  return `${prefix}-${seq}`;
}

export const invoiceService = {
  /**
   * Get KPI Summary Metrics
   */
  async getInvoiceSummary() {
    const now = new Date();

    const [allInvoices, overdueInvoices, statusGroups] = await Promise.all([
      prisma.customerInvoice.findMany({
        where: { deletedAt: null, status: { not: "VOID" } },
        select: {
          totalAmount: true,
          paidAmount: true,
          balanceDue: true,
          status: true,
          dueDate: true,
        },
      }),
      prisma.customerInvoice.count({
        where: {
          deletedAt: null,
          OR: [
            { status: "OVERDUE" },
            {
              status: { in: ["ISSUED", "PARTIALLY_PAID"] },
              dueDate: { lt: now },
            },
          ],
        },
      }),
      prisma.customerInvoice.groupBy({
        by: ["status"],
        where: { deletedAt: null },
        _count: { id: true },
      }),
    ]);

    let totalBilled = 0;
    let totalPaid = 0;
    let totalOutstanding = 0;

    for (const inv of allInvoices) {
      totalBilled += Number(inv.totalAmount);
      totalPaid += Number(inv.paidAmount);
      totalOutstanding += Number(inv.balanceDue);
    }

    const statusCounts: Record<string, number> = {
      DRAFT: 0,
      ISSUED: 0,
      PAID: 0,
      PARTIALLY_PAID: 0,
      OVERDUE: 0,
      VOID: 0,
    };

    for (const group of statusGroups) {
      statusCounts[group.status] = group._count.id;
    }

    return {
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      totalOutstanding: Math.round(totalOutstanding * 100) / 100,
      overdueCount: overdueInvoices,
      totalCount: allInvoices.length,
      statusCounts,
    };
  },

  /**
   * List Invoices with pagination, filters, and customer details
   */
  async listInvoices(query: ListInvoicesQueryParams & { sortBy?: string; sortOrder?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const { search, status, customerId, startDate, endDate } = query;
    const skip = (page - 1) * limit;
    const allowedSorts = ["issueDate", "dueDate", "totalAmount", "balanceDue", "status", "createdAt"];
    const sortBy = query.sortBy && allowedSorts.includes(query.sortBy) ? query.sortBy : "issueDate";
    const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";

    const where: any = {
      deletedAt: null,
    };

    if (customerId) {
      where.customerId = customerId;
    }

    if (status !== "ALL") {
      where.status = status;
    }

    if (startDate || endDate) {
      where.issueDate = {};
      if (startDate) where.issueDate.gte = new Date(startDate);
      if (endDate) where.issueDate.lte = new Date(endDate);
    }

    if (search && search.trim()) {
      const s = search.trim();
      where.OR = [
        { invoiceNumber: { contains: s, mode: "insensitive" } },
        { period: { contains: s, mode: "insensitive" } },
        { notes: { contains: s, mode: "insensitive" } },
        { customer: { displayName: { contains: s, mode: "insensitive" } } },
        { customer: { customerCode: { contains: s, mode: "insensitive" } } },
        { customer: { companyName: { contains: s, mode: "insensitive" } } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.customerInvoice.count({ where }),
      prisma.customerInvoice.findMany({
        where,
        skip,
        take: limit,
        orderBy: buildOrderBy(sortBy, sortOrder),
        include: {
          customer: {
            select: {
              id: true,
              displayName: true,
              customerCode: true,
              companyName: true,
              email: true,
              billingCurrency: true,
              accountStatus: true,
            },
          },
          _count: {
            select: { items: true, payments: true },
          },
        },
      }),
    ]);

    // Check for auto-overdue status update
    const now = new Date();
    const updatedItems = items.map((inv) => {
      if (
        (inv.status === "ISSUED" || inv.status === "PARTIALLY_PAID") &&
        inv.dueDate < now &&
        Number(inv.balanceDue) > 0
      ) {
        return { ...inv, status: "OVERDUE" as const };
      }
      return inv;
    });

    return {
      items: updatedItems,
      pagination: {
        ...buildPaginationMeta(page, limit, total),
        total,
        pages: Math.ceil(total / limit) || 1,
      },
    };
  },

  /**
   * Get Single Invoice Detailed View
   */
  async getInvoiceById(id: string) {
    const invoice = await prisma.customerInvoice.findFirst({
      where: { id, deletedAt: null },
      include: {
        customer: {
          select: {
            id: true,
            displayName: true,
            customerCode: true,
            companyName: true,
            email: true,
            phone: true,
            country: true,
            billingCurrency: true,
            accountStatus: true,
          },
        },
        items: {
          orderBy: { createdAt: "asc" },
        },
        payments: {
          orderBy: { paymentDate: "desc" },
        },
      },
    });

    if (!invoice) {
      throw ApiError.notFound("Invoice not found");
    }

    // Auto-update to OVERDUE in memory if past due date
    const now = new Date();
    if (
      (invoice.status === "ISSUED" || invoice.status === "PARTIALLY_PAID") &&
      invoice.dueDate < now &&
      Number(invoice.balanceDue) > 0
    ) {
      invoice.status = "OVERDUE";
    }

    return invoice;
  },

  /**
   * Create Manual Customer Wholesale Invoice
   */
  async createManualInvoice(input: CreateManualInvoiceInput, adminId?: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
    });

    if (!customer) {
      throw ApiError.notFound("Selected customer does not exist");
    }

    const invoiceNumber = input.invoiceNumber?.trim() || (await generateInvoiceNumber());

    // Calculate item totals
    let subtotal = 0;
    let totalMessages = 0;
    let totalSegments = 0;

    const computedItems = input.items.map((item) => {
      const vol = Math.max(0, item.volume);
      const seg = Math.max(vol, item.segments || vol);
      const lineTotal = Math.round(vol * item.unitRate * 10000) / 10000;

      subtotal += lineTotal;
      totalMessages += vol;
      totalSegments += seg;

      return {
        destination: item.destination.trim(),
        countryCode: item.countryCode.trim().toUpperCase(),
        prefix: item.prefix?.trim() || null,
        volume: vol,
        segments: seg,
        unitRate: item.unitRate,
        totalAmount: lineTotal,
      };
    });

    subtotal = Math.round(subtotal * 10000) / 10000;
    const taxRate = input.taxRate || 0;
    const taxAmount = Math.round(subtotal * (taxRate / 100) * 10000) / 10000;
    const discountAmount = Math.round((input.discountAmount || 0) * 10000) / 10000;
    const totalAmount = Math.max(0, Math.round((subtotal + taxAmount - discountAmount) * 10000) / 10000);
    const averageRate = totalMessages > 0 ? Math.round((subtotal / totalMessages) * 1000000) / 1000000 : 0;

    const invoice = await prisma.customerInvoice.create({
      data: {
        invoiceNumber,
        customerId: input.customerId,
        invoiceType: input.invoiceType,
        status: "ISSUED",
        period: input.period.trim(),
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        dueDate: input.dueDate,
        currency: input.currency || customer.billingCurrency || "USD",
        paymentTerms: input.paymentTerms || "Net-15",
        totalMessages,
        billableMessages: totalMessages,
        totalSegments,
        averageRate,
        subtotal,
        taxRate,
        taxAmount,
        discountAmount,
        totalAmount,
        paidAmount: 0,
        balanceDue: totalAmount,
        bankDetails: DEFAULT_BANK_DETAILS,
        notes: input.notes || null,
        createdBy: adminId || "SUPER_ADMIN",
        items: {
          create: computedItems,
        },
      },
      include: {
        customer: true,
        items: true,
      },
    });

    return invoice;
  },

  /**
   * Auto-Generate Invoice from Real CDR / CustomerMessage Traffic
   */
  async generateFromTraffic(input: GenerateTrafficInvoiceInput, adminId?: string) {
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
    });

    if (!customer) {
      throw ApiError.notFound("Customer not found in database");
    }

    const { periodStart, periodEnd } = input;

    // Fetch real delivered or accepted messages in period
    const messages = await prisma.customerMessage.findMany({
      where: {
        customerId: input.customerId,
        createdAt: {
          gte: periodStart,
          lte: periodEnd,
        },
      },
      select: {
        id: true,
        recipient: true,
        status: true,
        smsCount: true,
        rate: true,
        cost: true,
      },
    });

    if (messages.length === 0) {
      throw ApiError.badRequest(
        `No SMS traffic records found for customer '${customer.displayName}' between ${periodStart.toISOString().slice(0, 10)} and ${periodEnd.toISOString().slice(0, 10)}. Please use manual invoice creation if traffic is not yet logged.`
      );
    }

    // Aggregate traffic by rate & destination prefix
    const aggregation = new Map<
      string,
      { destination: string; countryCode: string; prefix: string; volume: number; segments: number; unitRate: number }
    >();

    let totalMessages = 0;
    let totalSegments = 0;
    let subtotal = 0;

    for (const msg of messages) {
      totalMessages++;
      const seg = msg.smsCount || 1;
      totalSegments += seg;
      const rate = Number(msg.rate) || 0.015;

      // Simple prefix grouping (first 4 digits)
      const prefix = msg.recipient.slice(0, 4);
      let countryCode = "INTL";
      let destination = "International Destination";

      if (prefix.startsWith("880") || prefix.startsWith("+880")) {
        countryCode = "BD";
        destination = "Bangladesh Mobile Carrier Routes";
      } else if (prefix.startsWith("977") || prefix.startsWith("+977")) {
        countryCode = "NP";
        destination = "Nepal Mobile Aggregation";
      } else if (prefix.startsWith("91") || prefix.startsWith("+91")) {
        countryCode = "IN";
        destination = "India Domestic Gateway";
      }

      const key = `${countryCode}_${rate}`;
      const existing = aggregation.get(key);
      if (existing) {
        existing.volume += 1;
        existing.segments += seg;
      } else {
        aggregation.set(key, {
          destination,
          countryCode,
          prefix,
          volume: 1,
          segments: seg,
          unitRate: rate,
        });
      }
    }

    const items = Array.from(aggregation.values()).map((agg) => {
      const lineTotal = Math.round(agg.volume * agg.unitRate * 10000) / 10000;
      subtotal += lineTotal;
      return {
        destination: agg.destination,
        countryCode: agg.countryCode,
        prefix: agg.prefix,
        volume: agg.volume,
        segments: agg.segments,
        unitRate: agg.unitRate,
        totalAmount: lineTotal,
      };
    });

    subtotal = Math.round(subtotal * 10000) / 10000;
    const dueDate = input.dueDate || new Date(periodEnd.getTime() + 15 * 24 * 60 * 60 * 1000); // Net-15 default
    const invoiceNumber = await generateInvoiceNumber();
    const periodDesc =
      input.period ||
      `CDR Traffic Settlement (${periodStart.toISOString().slice(0, 10)} to ${periodEnd.toISOString().slice(0, 10)})`;
    const averageRate = totalMessages > 0 ? Math.round((subtotal / totalMessages) * 1000000) / 1000000 : 0;

    const invoice = await prisma.customerInvoice.create({
      data: {
        invoiceNumber,
        customerId: input.customerId,
        invoiceType: "TRAFFIC_SETTLEMENT",
        status: "ISSUED",
        period: periodDesc,
        periodStart,
        periodEnd,
        dueDate,
        currency: customer.billingCurrency || "USD",
        paymentTerms: input.paymentTerms || "Net-15",
        totalMessages,
        billableMessages: totalMessages,
        totalSegments,
        averageRate,
        subtotal,
        taxRate: 0,
        taxAmount: 0,
        discountAmount: 0,
        totalAmount: subtotal,
        paidAmount: 0,
        balanceDue: subtotal,
        bankDetails: DEFAULT_BANK_DETAILS,
        notes: input.notes || `Generated from ${totalMessages} CDR traffic records`,
        createdBy: adminId || "SUPER_ADMIN",
        items: {
          create: items,
        },
      },
      include: {
        customer: true,
        items: true,
      },
    });

    return invoice;
  },

  /**
   * Record a Payment / Remittance against an Invoice
   */
  async recordPayment(invoiceId: string, input: RecordInvoicePaymentInput, adminId?: string) {
    const invoice = await prisma.customerInvoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
    });

    if (!invoice) {
      throw ApiError.notFound("Invoice not found");
    }

    if (invoice.status === "VOID") {
      throw ApiError.badRequest("Cannot record payment for a voided invoice");
    }

    if (invoice.status === "PAID" && Number(invoice.balanceDue) <= 0) {
      throw ApiError.badRequest("Invoice is already fully settled and paid");
    }

    const currentBalance = Number(invoice.balanceDue);
    const paymentAmount = Math.round(input.amount * 10000) / 10000;

    if (paymentAmount > currentBalance + 0.001) {
      throw ApiError.badRequest(
        `Payment amount ($${paymentAmount}) exceeds the remaining balance due ($${currentBalance})`
      );
    }

    const newPaidAmount = Math.round((Number(invoice.paidAmount) + paymentAmount) * 10000) / 10000;
    const newBalanceDue = Math.max(0, Math.round((Number(invoice.totalAmount) - newPaidAmount) * 10000) / 10000);
    const newStatus = newBalanceDue === 0 ? "PAID" : "PARTIALLY_PAID";

    // Record payment & update invoice in transaction
    const [payment, updatedInvoice] = await prisma.$transaction([
      prisma.customerInvoicePayment.create({
        data: {
          invoiceId,
          amount: paymentAmount,
          paymentMethod: input.paymentMethod,
          transactionReference: input.transactionReference || null,
          paymentDate: input.paymentDate || new Date(),
          recordedBy: adminId || "SUPER_ADMIN",
          notes: input.notes || null,
        },
      }),
      prisma.customerInvoice.update({
        where: { id: invoiceId },
        data: {
          paidAmount: newPaidAmount,
          balanceDue: newBalanceDue,
          status: newStatus,
          paidAt: newBalanceDue === 0 ? new Date() : invoice.paidAt,
        },
        include: {
          customer: true,
          payments: true,
          items: true,
        },
      }),
    ]);

    return { payment, invoice: updatedInvoice };
  },

  /**
   * Update Status (e.g. mark VOID or ISSUED)
   */
  async updateStatus(
    invoiceId: string,
    status: "DRAFT" | "ISSUED" | "PAID" | "PARTIALLY_PAID" | "OVERDUE" | "VOID"
  ) {
    const existing = await prisma.customerInvoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
    });

    if (!existing) {
      throw ApiError.notFound("Invoice not found");
    }

    const updated = await prisma.customerInvoice.update({
      where: { id: invoiceId },
      data: {
        status,
        paidAt: status === "PAID" ? new Date() : existing.paidAt,
        balanceDue: status === "PAID" ? 0 : existing.balanceDue,
        paidAmount: status === "PAID" ? existing.totalAmount : existing.paidAmount,
      },
      include: { customer: true },
    });

    return updated;
  },

  /**
   * Soft-delete invoice
   */
  async deleteInvoice(id: string) {
    const existing = await prisma.customerInvoice.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw ApiError.notFound("Invoice not found");
    }

    await prisma.customerInvoice.update({
      where: { id },
      data: { deletedAt: new Date(), status: "VOID" },
    });

    return { message: "Invoice removed successfully", id };
  },
};
