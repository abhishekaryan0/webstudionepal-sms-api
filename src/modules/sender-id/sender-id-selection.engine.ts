import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/api-error.js";
import {
  SenderId,
  SenderIdSelectionPolicy,
  SenderIdPolicyMember,
  SenderMessageCategory,
} from "../../generated/prisma/client.js";

export interface SelectionContext {
  customerId: string;
  destinationNumber: string; // e.g. "8801712345678" or "9779812345678"
  countryCode?: string; // e.g. "BD", "NP", "IN", "GLOBAL"
  messageCategory?: SenderMessageCategory;
  requestedSenderId?: string; // Explicit sender requested by client
  supplierId?: string;
  isProduction?: boolean; // If true, strictly rejects test-only
}

export interface SelectionResult {
  selectedSenderId: string; // The identity string, e.g. "WEBSTUDIOSMS-OTP"
  senderIdRecord: SenderId;
  policyUsed: SenderIdSelectionPolicy | null;
  strategyUsed: string;
  reason: string;
}

export interface EligibilityEvaluation {
  isEligible: boolean;
  reasons: string[];
}

export class SenderIdSelectionEngine {
  /**
   * Validate whether a specific sender ID record is eligible for a given customer & destination
   */
  public evaluateEligibility(
    sender: SenderId & {
      customerAssignments?: { customerId: string; assignmentStatus: string }[];
      supplierCompatibilities?: { supplierId: string; compatibilityStatus: string }[];
    },
    context: SelectionContext
  ): EligibilityEvaluation {
    const reasons: string[] = [];

    // 1. Operational status must be ACTIVE
    if (sender.operationalStatus !== "ACTIVE") {
      reasons.push(`Operational status is ${sender.operationalStatus} (must be ACTIVE)`);
    }

    // 2. Approval status must be APPROVED
    if (sender.approvalStatus !== "APPROVED") {
      reasons.push(`Approval status is ${sender.approvalStatus} (only APPROVED identities permitted)`);
    }

    // 3. Must be production eligible for live traffic
    if (context.isProduction !== false && !sender.isProductionEligible) {
      reasons.push("Identity is not approved as production eligible");
    }

    // 4. Test-only restriction
    if (context.isProduction !== false && sender.isTest) {
      reasons.push("Test-only sender identity (WEBSTUDIOTEST) cannot be dispatched in production");
    }

    // 5. Expiration check
    if (sender.expiryDate && new Date(sender.expiryDate).getTime() < Date.now()) {
      reasons.push(`Identity expired on ${new Date(sender.expiryDate).toISOString()}`);
    }

    // 6. Customer Authorization
    if (sender.customerAssignments && sender.customerAssignments.length > 0) {
      const isAssigned = sender.customerAssignments.some(
        (a) => a.customerId === context.customerId && a.assignmentStatus === "ACTIVE"
      );
      if (!isAssigned) {
        reasons.push(`Sender ID is assigned to other accounts and not authorized for customer ${context.customerId}`);
      }
    }

    // 7. Destination Country match
    if (context.countryCode && sender.countryCode && sender.countryCode !== "GLOBAL") {
      if (sender.countryCode.toUpperCase() !== context.countryCode.toUpperCase()) {
        reasons.push(`Country mismatch: identity is registered for ${sender.countryCode}, request is ${context.countryCode}`);
      }
    }

    // 8. Message Category match
    if (context.messageCategory && sender.messageCategory !== "OTHER") {
      if (sender.messageCategory !== context.messageCategory) {
        reasons.push(`Category mismatch: identity category is ${sender.messageCategory}, request is ${context.messageCategory}`);
      }
    }

    // 9. Supplier Compatibility check if supplier specified
    if (context.supplierId && sender.supplierCompatibilities && sender.supplierCompatibilities.length > 0) {
      const compat = sender.supplierCompatibilities.find((c) => c.supplierId === context.supplierId);
      if (compat && compat.compatibilityStatus === "NOT_SUPPORTED") {
        reasons.push(`Upstream supplier does not support sender identity ${sender.senderId}`);
      }
    }

    return {
      isEligible: reasons.length === 0,
      reasons,
    };
  }

  /**
   * Resolve and execute the active selection policy for a customer submission
   */
  public async selectSenderId(context: SelectionContext): Promise<SelectionResult> {
    const derivedCountry = context.countryCode || this.deriveCountryFromNumber(context.destinationNumber);
    const enrichedContext = { ...context, countryCode: derivedCountry };

    // 1. Check if customer has a specific active selection policy matching category or country
    const policies = await prisma.senderIdSelectionPolicy.findMany({
      where: {
        status: "ACTIVE",
        OR: [
          { customerId: context.customerId },
          { customerId: null }, // Global fallback policies
        ],
      },
      include: {
        members: {
          where: { enabled: true },
          include: {
            senderId: {
              include: {
                customerAssignments: true,
                supplierCompatibilities: true,
              },
            },
          },
          orderBy: { priority: "asc" },
        },
      },
      orderBy: [
        { customerId: "desc" }, // Customer-specific first
        { createdAt: "desc" },
      ],
    });

    // Find the best matching policy
    let selectedPolicy: (typeof policies)[0] | null = null;
    for (const p of policies) {
      if (p.countryCode && p.countryCode !== "GLOBAL" && p.countryCode !== derivedCountry) {
        continue;
      }
      if (p.messageCategory && context.messageCategory && p.messageCategory !== context.messageCategory) {
        continue;
      }
      selectedPolicy = p;
      break;
    }

    // If a policy is found, evaluate its members
    if (selectedPolicy && selectedPolicy.members.length > 0) {
      const eligibleMembers = selectedPolicy.members.filter((m) => {
        const evalRes = this.evaluateEligibility(m.senderId, enrichedContext);
        return evalRes.isEligible;
      });

      if (eligibleMembers.length > 0) {
        return this.executeStrategy(selectedPolicy, eligibleMembers, enrichedContext);
      }
    }

    // 2. If no policy matched or policy had no eligible members, check customer's directly assigned sender IDs
    const directAssignments = await prisma.senderIdCustomerAssignment.findMany({
      where: {
        customerId: context.customerId,
        assignmentStatus: "ACTIVE",
      },
      include: {
        senderId: {
          include: {
            customerAssignments: true,
            supplierCompatibilities: true,
          },
        },
      },
    });

    const eligibleDirect = directAssignments
      .map((a) => a.senderId)
      .filter((s) => s.deletedAt === null)
      .filter((s) => this.evaluateEligibility(s, enrichedContext).isEligible);

    if (eligibleDirect.length > 0) {
      // If client specifically requested one of their assigned identities
      if (context.requestedSenderId) {
        const match = eligibleDirect.find(
          (s) => s.senderId.toUpperCase() === context.requestedSenderId!.toUpperCase()
        );
        if (match) {
          return {
            selectedSenderId: match.senderId,
            senderIdRecord: match,
            policyUsed: null,
            strategyUsed: "MANUAL_ASSIGNED",
            reason: `Explicitly requested authorized sender identity: ${match.senderId}`,
          };
        }

        // If requested sender is a valid numeric MSISDN / phone number CLI, allow it if not blocked
        const cleanReq = context.requestedSenderId.trim();
        const isNum = /^\+?[0-9]{3,16}$/.test(cleanReq);
        if (isNum) {
          const blocked = await prisma.senderId.findFirst({
            where: {
              senderId: { equals: cleanReq, mode: "insensitive" },
              OR: [
                { operationalStatus: "SUSPENDED" },
                { approvalStatus: "REJECTED" },
                { approvalStatus: "SUSPENDED" },
              ],
              deletedAt: null,
            },
          });

          if (!blocked) {
            return {
              selectedSenderId: cleanReq,
              senderIdRecord: {
                id: "dynamic-numeric-cli",
                senderId: cleanReq,
                displayName: cleanReq,
                senderType: "NUMERIC",
                countryCode: derivedCountry,
                messageCategory: context.messageCategory || "OTHER",
                approvalStatus: "APPROVED",
                operationalStatus: "ACTIVE",
                isTest: false,
                isProductionEligible: true,
                registrationReference: null,
                description: "Dynamic Numeric Originator CLI",
                approvalDate: new Date(),
                expiryDate: null,
                internalNotes: null,
                createdBy: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                deletedAt: null,
              } as any,
              policyUsed: null,
              strategyUsed: "DYNAMIC_WHOLESALE",
              reason: `Accepted valid dynamic numeric originator CLI: ${cleanReq}`,
            };
          }
        }
      }

      // Default to first eligible directly assigned sender ID
      const firstDirect = eligibleDirect[0];
      if (firstDirect) {
        return {
          selectedSenderId: firstDirect.senderId,
          senderIdRecord: firstDirect,
          policyUsed: null,
          strategyUsed: "DIRECT_ASSIGNMENT",
          reason: `Selected directly assigned customer sender ID: ${firstDirect.senderId}`,
        };
      }
    }

    // 3. Check shared global platform pool (unassigned to any specific customer)
    const platformPoolSenders = await prisma.senderId.findMany({
      where: {
        operationalStatus: "ACTIVE",
        approvalStatus: "APPROVED",
        isProductionEligible: true,
        isTest: false,
        deletedAt: null,
        customerAssignments: { none: {} }, // Shared pool
      },
      include: {
        customerAssignments: true,
        supplierCompatibilities: true,
      },
    });

    const eligiblePlatform = platformPoolSenders.filter(
      (s) => this.evaluateEligibility(s, enrichedContext).isEligible
    );

    if (eligiblePlatform.length > 0) {
      // If client requested a valid shared sender
      if (context.requestedSenderId) {
        const match = eligiblePlatform.find(
          (s) => s.senderId.toUpperCase() === context.requestedSenderId!.toUpperCase()
        );
        if (match) {
          return {
            selectedSenderId: match.senderId,
            senderIdRecord: match,
            policyUsed: null,
            strategyUsed: "MANUAL_PLATFORM_POOL",
            reason: `Requested shared platform sender identity: ${match.senderId}`,
          };
        }
      }

      const firstPlatform = eligiblePlatform[0];
      if (firstPlatform) {
        return {
          selectedSenderId: firstPlatform.senderId,
          senderIdRecord: firstPlatform,
          policyUsed: null,
          strategyUsed: "PLATFORM_POOL_FALLBACK",
          reason: `Selected verified platform pool sender ID: ${firstPlatform.senderId}`,
        };
      }
    }

    // 4. If customer has NO directly assigned sender ID restrictions and no active policy,
    // allow valid dynamic wholesale sender IDs (alphanumeric 1-16 chars or numeric 3-16 digits)
    if (context.requestedSenderId) {
      const cleanReq = context.requestedSenderId.trim();
      const isNum = /^\+?[0-9]{3,16}$/.test(cleanReq);
      const isAlpha = /^[A-Za-z0-9 _.-]{1,16}$/.test(cleanReq);

      if (directAssignments.length === 0 && (isNum || isAlpha)) {
        // Ensure identity is not suspended or blacklisted
        const blocked = await prisma.senderId.findFirst({
          where: {
            senderId: { equals: cleanReq, mode: "insensitive" },
            OR: [
              { operationalStatus: "SUSPENDED" },
              { approvalStatus: "REJECTED" },
              { approvalStatus: "SUSPENDED" },
            ],
            deletedAt: null,
          },
        });

        if (!blocked) {
          return {
            selectedSenderId: cleanReq,
            senderIdRecord: {
              id: "dynamic-wholesale",
              senderId: cleanReq,
              displayName: cleanReq,
              senderType: isNum ? "NUMERIC" : "ALPHANUMERIC",
              countryCode: derivedCountry,
              messageCategory: context.messageCategory || "OTHER",
              approvalStatus: "APPROVED",
              operationalStatus: "ACTIVE",
              isTest: false,
              isProductionEligible: true,
              registrationReference: null,
              description: "Dynamic Wholesale Sender Identity",
              approvalDate: new Date(),
              expiryDate: null,
              internalNotes: null,
              createdBy: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              deletedAt: null,
            } as any,
            policyUsed: null,
            strategyUsed: "DYNAMIC_WHOLESALE",
            reason: `Accepted valid dynamic wholesale sender identity: ${cleanReq}`,
          };
        }
      }

      throw ApiError.badRequest(
        `Requested sender ID '${context.requestedSenderId}' is not authorized, inactive, or not approved for destination country ${derivedCountry}.`
      );
    }

    // If no specific sender was requested and customer has no direct assignments, fall back to WEBSTUDIOSMS default
    if (directAssignments.length === 0) {
      return {
        selectedSenderId: "WEBSTUDIOSMS",
        senderIdRecord: {
          id: "default-wholesale",
          senderId: "WEBSTUDIOSMS",
          displayName: "WEBSTUDIOSMS",
          senderType: "ALPHANUMERIC",
          countryCode: "GLOBAL",
          messageCategory: "OTHER",
          approvalStatus: "APPROVED",
          operationalStatus: "ACTIVE",
          isTest: false,
          isProductionEligible: true,
          registrationReference: null,
          description: "Default Wholesale System Sender ID",
          approvalDate: new Date(),
          expiryDate: null,
          internalNotes: null,
          createdBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        } as any,
        policyUsed: null,
        strategyUsed: "SYSTEM_DEFAULT",
        reason: "Applied default wholesale platform sender ID: WEBSTUDIOSMS",
      };
    }

    throw ApiError.badRequest(
      `No authorized and approved sender ID found for customer in country ${derivedCountry}. Please register or request approval for a sender identity.`
    );
  }

  /**
   * Executes policy selection algorithm
   */
  private async executeStrategy(
    policy: SenderIdSelectionPolicy,
    eligibleMembers: (SenderIdPolicyMember & { senderId: SenderId })[],
    context: SelectionContext
  ): Promise<SelectionResult> {
    const firstMember = eligibleMembers[0]!;

    switch (policy.selectionStrategy) {
      case "FIXED": {
        const chosen = eligibleMembers[0] || firstMember;
        return {
          selectedSenderId: chosen.senderId.senderId,
          senderIdRecord: chosen.senderId,
          policyUsed: policy,
          strategyUsed: "FIXED",
          reason: `Policy ${policy.name}: Fixed primary sender identity ${chosen.senderId.senderId}`,
        };
      }

      case "ROUND_ROBIN": {
        // Concurrency-safe atomic index increment on policy record
        const updatedPolicy = await prisma.senderIdSelectionPolicy.update({
          where: { id: policy.id },
          data: {
            lastIndex: {
              increment: 1,
            },
          },
          select: { lastIndex: true },
        });

        const slot = Math.abs(updatedPolicy.lastIndex) % eligibleMembers.length;
        const chosen = eligibleMembers[slot] || firstMember;

        return {
          selectedSenderId: chosen.senderId.senderId,
          senderIdRecord: chosen.senderId,
          policyUsed: policy,
          strategyUsed: "ROUND_ROBIN",
          reason: `Policy ${policy.name}: Round Robin slot ${slot + 1} of ${eligibleMembers.length} (${chosen.senderId.senderId})`,
        };
      }

      case "WEIGHTED": {
        // Proportional lottery based on member weights
        const totalWeight = eligibleMembers.reduce((sum, m) => sum + (m.weight || 10), 0);
        let random = Math.floor(Math.random() * totalWeight);

        let chosen = eligibleMembers[0] || firstMember;
        for (const member of eligibleMembers) {
          random -= member.weight || 10;
          if (random < 0) {
            chosen = member;
            break;
          }
        }

        return {
          selectedSenderId: chosen.senderId.senderId,
          senderIdRecord: chosen.senderId,
          policyUsed: policy,
          strategyUsed: "WEIGHTED",
          reason: `Policy ${policy.name}: Weighted selection allocated ${chosen.weight}/${totalWeight} weight (${chosen.senderId.senderId})`,
        };
      }

      case "LEAST_USED": {
        // Find member with lowest usage in last 24h
        const now = new Date();
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const usageRecords = await prisma.senderIdUsage.findMany({
          where: {
            senderIdId: { in: eligibleMembers.map((m) => m.senderIdId) },
            usageDate: { gte: startOfDay },
          },
        });

        const usageMap = new Map<string, number>();
        usageRecords.forEach((u) => {
          usageMap.set(u.senderIdId, (usageMap.get(u.senderIdId) || 0) + u.submittedCount);
        });

        let lowestCount = Infinity;
        let chosen = eligibleMembers[0] || firstMember;

        for (const m of eligibleMembers) {
          const count = usageMap.get(m.senderIdId) || 0;
          if (count < lowestCount) {
            lowestCount = count;
            chosen = m;
          }
        }

        return {
          selectedSenderId: chosen.senderId.senderId,
          senderIdRecord: chosen.senderId,
          policyUsed: policy,
          strategyUsed: "LEAST_USED",
          reason: `Policy ${policy.name}: Least used with ${lowestCount} messages dispatched today (${chosen.senderId.senderId})`,
        };
      }

      case "MANUAL": {
        if (context.requestedSenderId) {
          const match = eligibleMembers.find(
            (m) => m.senderId.senderId.toUpperCase() === context.requestedSenderId!.toUpperCase()
          );
          if (match) {
            return {
              selectedSenderId: match.senderId.senderId,
              senderIdRecord: match.senderId,
              policyUsed: policy,
              strategyUsed: "MANUAL",
              reason: `Policy ${policy.name}: Manual requested match (${match.senderId.senderId})`,
            };
          }
        }

        const fallback = eligibleMembers[0] || firstMember;
        return {
          selectedSenderId: fallback.senderId.senderId,
          senderIdRecord: fallback.senderId,
          policyUsed: policy,
          strategyUsed: "MANUAL_DEFAULT",
          reason: `Policy ${policy.name}: Manual default (${fallback.senderId.senderId})`,
        };
      }
    }
  }

  /**
   * Derive ISO country from international dial code
   */
  public deriveCountryFromNumber(destination: string): string {
    const clean = destination.replace(/[^0-9]/g, "");
    if (clean.startsWith("880")) return "BD";
    if (clean.startsWith("977")) return "NP";
    if (clean.startsWith("91")) return "IN";
    if (clean.startsWith("65")) return "SG";
    if (clean.startsWith("60")) return "MY";
    if (clean.startsWith("971")) return "AE";
    if (clean.startsWith("1")) return "US";
    return "GLOBAL";
  }
}

export const senderSelectionEngine = new SenderIdSelectionEngine();
