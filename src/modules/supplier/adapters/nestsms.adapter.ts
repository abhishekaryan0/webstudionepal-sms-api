import {
  ISupplierAdapter,
  ConnectionTestResult,
  SupplierBalanceResult,
  SendSmsPayload,
  SendSmsResult,
  DlrReportItem,
} from "./supplier.adapter.interface.js";

export class NestSmsAdapter implements ISupplierAdapter {
  private formatUrl(baseUrl: string, path: string): string {
    const cleanBase = (baseUrl || "https://auth.nestsms.com")
      .trim()
      .replace(/\/api\/v1\/sms\/?$/i, "")
      .replace(/\/+$/, "");
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    return `${cleanBase}${cleanPath}`;
  }

  async testConnection(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<ConnectionTestResult> {
    const startTime = Date.now();
    const apiKey = credentials.apiKey || credentials.password || "";

    if (!apiKey) {
      return {
        success: false,
        statusCode: 400,
        latencyMs: 0,
        status: "DISCONNECTED",
        message: "Nest SMS requires a valid X-API-Key token.",
      };
    }

    try {
      const endpoint = this.formatUrl(baseUrl, "/api/v1/sms/test");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(endpoint, {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const latencyMs = Date.now() - startTime;
      const data: any = await response.json().catch(() => ({}));

      if (response.ok && data?.success) {
        const orgName = data?.data?.organization?.name || data?.organization?.name || "Unknown Org";
        const keyType = data?.data?.api_key?.key_type || data?.apiKey?.key_type || "unknown";
        return {
          success: true,
          statusCode: response.status,
          latencyMs,
          status: "CONNECTED",
          message: `Nest SMS connected (${orgName}, ${keyType} key).`,
          details: data,
        };
      }

      return {
        success: false,
        statusCode: response.status,
        latencyMs,
        status: "DISCONNECTED",
        message: data?.error || data?.message || `Nest SMS returned HTTP ${response.status}`,
        details: data,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err?.name === "AbortError";
      return {
        success: false,
        statusCode: isTimeout ? 504 : 500,
        latencyMs,
        status: "DISCONNECTED",
        message: isTimeout ? "Nest SMS connection timed out after 8s" : `Connection failed: ${err.message}`,
      };
    }
  }

  async getBalance(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<SupplierBalanceResult> {
    const apiKey = credentials.apiKey || credentials.password || "";
    if (!apiKey) {
      return {
        success: false,
        balance: 0,
        currency: "NPR",
        error: "Missing Nest SMS API key",
      };
    }

    try {
      const endpoint = this.formatUrl(baseUrl, "/api/v1/sms/balance");
      const response = await fetch(endpoint, {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
          Accept: "application/json",
        },
      });
      const data: any = await response.json().catch(() => ({}));

      if (response.ok && data?.success && data?.data) {
        return {
          success: true,
          balance: Number(data.data.balance) || 0,
          currency: data.data.currency || "NPR",
          rawResponse: data,
        };
      }

      return {
        success: false,
        balance: 0,
        currency: "NPR",
        error: data?.error || `Nest SMS balance error HTTP ${response.status}`,
        rawResponse: data,
      };
    } catch (err: any) {
      return {
        success: false,
        balance: 0,
        currency: "NPR",
        error: err?.message || "Failed to fetch Nest SMS balance",
      };
    }
  }

  private cachedOtpTemplate: { id: string; variables: string[]; fetchedAt: number } | null = null;

  private async getVerifiedOtpTemplate(
    baseUrl: string,
    apiKey: string,
  ): Promise<{ id: string; variables: string[] } | null> {
    if (this.cachedOtpTemplate && Date.now() - this.cachedOtpTemplate.fetchedAt < 5 * 60 * 1000) {
      return { id: this.cachedOtpTemplate.id, variables: this.cachedOtpTemplate.variables };
    }
    try {
      const endpoint = this.formatUrl(baseUrl, "/api/v1/sms/templates?message_type=otp&is_verified=true&is_active=true");
      const res = await fetch(endpoint, {
        method: "GET",
        headers: { "X-API-Key": apiKey, Accept: "application/json" },
      });
      const data: any = await res.json().catch(() => ({}));
      const list: any[] = data?.data?.templates || data?.templates || [];
      const tpl = list.find((t) => t?.is_active && t?.is_verified && t?.id);
      if (tpl) {
        const variables = Array.isArray(tpl.variables) ? tpl.variables.map(String) : ["otp"];
        this.cachedOtpTemplate = { id: String(tpl.id), variables, fetchedAt: Date.now() };
        return { id: String(tpl.id), variables };
      }
    } catch {
      // ignore template lookup failure
    }
    return null;
  }

  private buildOtpTemplateVariables(
    templateVars: string[],
    content: string,
    senderId?: string,
  ): Record<string, string> {
    const otpMatch = content.match(/\b(\d{4,8})\b/);
    const otp = otpMatch?.[1] ?? content.trim().slice(0, 12);
    const expiryMatch = content.match(/(\d+)\s*(?:min|minute|minutes)/i);
    const expiry = expiryMatch?.[1] ?? "5";
    const company = senderId && senderId !== "WEBSTUDIOSMS" ? senderId : "SSHOP";

    const vars: Record<string, string> = {};
    for (const key of templateVars) {
      const lower = key.toLowerCase();
      if (lower.includes("otp") || lower.includes("code") || lower.includes("pin") || lower.includes("token")) {
        vars[key] = otp;
      } else if (lower.includes("expir") || lower.includes("valid") || lower.includes("min") || lower.includes("time")) {
        vars[key] = expiry;
      } else if (lower.includes("company") || lower.includes("app") || lower.includes("brand") || lower.includes("name")) {
        vars[key] = company;
      } else {
        vars[key] = otp;
      }
    }
    return vars;
  }

  async sendSms(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
    payload: SendSmsPayload,
  ): Promise<SendSmsResult> {
    const apiKey = credentials.apiKey || credentials.password || "";
    if (!apiKey) {
      return {
        success: false,
        statusCode: 400,
        errorMessage: "Missing Nest SMS API key",
      };
    }

    try {
      const endpoint = this.formatUrl(baseUrl, "/api/v1/sms/send");
      const normalizeMobile = (m: string) => String(m).trim().replace(/^\+?977(?=\d{10}$)/, "");
      const normalizedTo = Array.isArray(payload.to)
        ? payload.to.map(normalizeMobile)
        : normalizeMobile(payload.to);
      const body: Record<string, any> = {
        to: normalizedTo,
        message: payload.content,
        message_type: payload.smsType === 1 ? "transactional" : "promotional",
      };
      if (payload.senderId && payload.senderId !== "WEBSTUDIOSMS") {
        body.sender_id = payload.senderId;
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "X-API-Key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      });

      const data: any = await response.json().catch(() => ({}));
      const batchId = data?.data?.batch_id;

      if (response.ok && data?.success) {
        return {
          success: true,
          statusCode: response.status,
          supplierMessageId: batchId,
          rawResponse: data,
        };
      }

      // If Nest SMS rejects an unapproved sender_id, retry once without sender_id so it uses the account default
      const rawErrText = `${data?.error || ""} ${data?.message || ""} ${data?.code || ""}`.toLowerCase();
      if (body.sender_id && rawErrText.includes("sender")) {
        await new Promise((r) => setTimeout(r, 1150));
        const fallbackBody = { ...body };
        delete fallbackBody.sender_id;
        const senderRetryRes = await fetch(endpoint, {
          method: "POST",
          headers: {
            "X-API-Key": apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(fallbackBody),
        });
        const senderRetryData: any = await senderRetryRes.json().catch(() => ({}));
        if (senderRetryRes.ok && senderRetryData?.success) {
          return {
            success: true,
            statusCode: senderRetryRes.status,
            supplierMessageId: senderRetryData?.data?.batch_id || senderRetryData?.data?.message_id,
            rawResponse: senderRetryData,
          };
        }
      }

      // If Nest SMS rejects raw OTP-like text, automatically retry using the account's verified OTP template
      if (
        response.status === 400 &&
        (data?.code === "OTP_CONTENT_REQUIRES_TEMPLATE" ||
          data?.code === "OTP_REQUIRES_TEMPLATE" ||
          String(data?.error || "").toLowerCase().includes("otp"))
      ) {
        // Respect Nest SMS 1 req/sec rate limit before fetching templates (if not cached)
        if (!this.cachedOtpTemplate || Date.now() - this.cachedOtpTemplate.fetchedAt >= 5 * 60 * 1000) {
          await new Promise((r) => setTimeout(r, 1150));
        }
        const tpl = await this.getVerifiedOtpTemplate(baseUrl, apiKey);
        if (tpl) {
          // Respect Nest SMS 1 req/sec rate limit before retrying send
          await new Promise((r) => setTimeout(r, 1150));
          const otpBody: Record<string, any> = {
            to: normalizedTo,
            template_id: tpl.id,
            message_type: "otp",
            variables: this.buildOtpTemplateVariables(tpl.variables, payload.content, payload.senderId),
          };
          if (payload.senderId && payload.senderId !== "WEBSTUDIOSMS") {
            otpBody.sender_id = payload.senderId;
          }
          const retryRes = await fetch(endpoint, {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(otpBody),
          });
          const retryData: any = await retryRes.json().catch(() => ({}));
          if (retryRes.ok && retryData?.success) {
            return {
              success: true,
              statusCode: retryRes.status,
              supplierMessageId: retryData?.data?.batch_id || retryData?.data?.message_id,
              rawResponse: retryData,
            };
          }
          return {
            success: false,
            statusCode: retryRes.status,
            rawResponse: retryData,
            errorMessage: retryData?.error || retryData?.message || `Nest SMS returned HTTP ${retryRes.status}`,
          };
        }
      }

      return {
        success: false,
        statusCode: response.status,
        rawResponse: data,
        errorMessage: data?.error || data?.message || `Nest SMS returned HTTP ${response.status}`,
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 500,
        errorMessage: err?.message || "Failed to send SMS via Nest SMS",
      };
    }
  }

  async getReports(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
    queryIds: string[],
  ): Promise<DlrReportItem[]> {
    const apiKey = credentials.apiKey || credentials.password || "";
    if (!apiKey || queryIds.length === 0) return [];

    const results: DlrReportItem[] = [];
    for (const batchId of queryIds) {
      try {
        const endpoint = this.formatUrl(baseUrl, `/api/v1/sms/status/${encodeURIComponent(batchId)}`);
        const response = await fetch(endpoint, {
          method: "GET",
          headers: {
            "X-API-Key": apiKey,
            Accept: "application/json",
          },
        });
        const data: any = await response.json().catch(() => ({}));
        const messages = data?.data?.data?.messages || data?.data?.messages || [];
        for (const msg of messages) {
          const statusText = String(msg.status || "pending").toLowerCase();
          results.push({
            queryId: batchId,
            destination: String(msg.recipient || ""),
            timestamp: msg.delivered_at || msg.failed_at || new Date().toISOString(),
            status: statusText,
            statusText,
            isDelivered: statusText === "delivered",
            cause: msg.error_message || msg.error_code || undefined,
          });
        }
      } catch {
        // skip failing batch lookup
      }
    }
    return results;
  }
}
