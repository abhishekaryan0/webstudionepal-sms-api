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
