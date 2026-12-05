import {
  ISupplierAdapter,
  ConnectionTestResult,
  SupplierBalanceResult,
  SendSmsPayload,
  SendSmsResult,
  DlrReportItem,
} from "./supplier.adapter.interface.js";

const EJOIN_ERROR_CODES: Record<number, string> = {
  0: "Success / Query Success",
  [-1]: "Authentication error (Invalid account or password)",
  [-2]: "IP limited access (IP not in EIMS whitelist)",
  [-3]: "SMS contains sensitive characters",
  [-4]: "SMS content is empty",
  [-5]: "SMS content is too long (exceeds 1024 chars)",
  [-6]: "Not a template SMS",
  [-7]: "Over maximum numbers allowed",
  [-8]: "Destination number is empty",
  [-9]: "Abnormal destination number format",
  [-10]: "Channel balance is insufficient to satisfy transmission",
  [-11]: "Delivery timing parameter error",
  [-12]: "Platform batch commit error, contact administrator",
  [-13]: "User account locked",
  1001: "NoRoute (No matching route in EIMS)",
  1002: "NoChannel (No active channel or SIM bank slot)",
  1003: "NoBalance (Supplier balance exhausted)",
  1004: "Unknown downstream gateway error",
  1005: "Send Refused by operator",
  1006: "Send Timeout on radio interface",
  1007: "Server Timeout",
  1008: "SupplierMccMncLimit reached",
  1009: "ConsumerMccMncLimit reached",
  1010: "NoSupplier available for prefix",
  1011: "Blacklisted destination number",
  1012: "Sensitive keyword violation",
  1013: "Daily sending limit reached",
};

export class EjoinEimsAdapter implements ISupplierAdapter {
  private formatBaseUrl(baseUrl: string): string {
    let clean = baseUrl.trim();
    if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
      clean = `http://${clean}`;
    }
    // If no port specified and bare IP/domain, EIMS default HTTP port is 20003
    try {
      const url = new URL(clean);
      if (!url.port) {
        url.port = "20003";
      }
      return url.origin;
    } catch {
      return clean.replace(/\/+$/, "");
    }
  }

  /**
   * Test connection to EJOIN EIMS using /getbalance endpoint
   * Spec: GET http://<Ip>:20003/getbalance?account=***&password=***
   */
  async testConnection(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string }
  ): Promise<ConnectionTestResult> {
    const formattedUrl = this.formatBaseUrl(baseUrl);
    const account = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";

    const url = new URL(`${formattedUrl}/getbalance`);
    url.searchParams.set("account", account);
    url.searchParams.set("password", password);

    const startTime = Date.now();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const response = await fetch(url.toString(), {
        method: "GET",
        headers: {
          "Content-Type": "application/json;charset=utf-8",
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const latencyMs = Date.now() - startTime;
      const rawText = await response.text();

      let json: any = null;
      try {
        json = JSON.parse(rawText);
      } catch {
        // Handle non-JSON or HTML response
      }

      if (response.ok && json && typeof json.status === "number") {
        const statusCode = json.status;
        const statusText = EJOIN_ERROR_CODES[statusCode] || `Code ${statusCode}`;

        if (statusCode === 0) {
          return {
            success: true,
            statusCode: 200,
            latencyMs,
            status: "CONNECTED",
            message: `EJOIN EIMS connection established successfully. Balance: ${json.balance || "0.00"}, Gift: ${json.gift || "0.00"}`,
            details: { balance: json.balance, gift: json.gift, raw: json },
          };
        } else if (statusCode === -1) {
          // Reachable, but authentication failed
          return {
            success: false,
            statusCode: 401,
            latencyMs,
            status: "DEGRADED",
            message: `EJOIN EIMS server reached, but authentication failed (-1): Invalid account or password.`,
            details: { errorCode: statusCode, errorName: statusText, raw: json },
          };
        } else if (statusCode === -2) {
          // Reachable, but IP restricted
          return {
            success: false,
            statusCode: 403,
            latencyMs,
            status: "DEGRADED",
            message: `EJOIN EIMS reached, but IP access restricted (-2): Add WebstudioSMS server IP to EIMS whitelist.`,
            details: { errorCode: statusCode, errorName: statusText, raw: json },
          };
        } else {
          return {
            success: false,
            statusCode: response.status,
            latencyMs,
            status: "DEGRADED",
            message: `EJOIN EIMS responded with error status ${statusCode}: ${statusText}`,
            details: { errorCode: statusCode, errorName: statusText, raw: json },
          };
        }
      }

      return {
        success: false,
        statusCode: response.status,
        latencyMs,
        status: "DISCONNECTED",
        message: `EJOIN EIMS returned HTTP status ${response.status}: ${rawText.slice(0, 150)}`,
        details: { raw: rawText.slice(0, 300) },
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err?.name === "AbortError";
      return {
        success: false,
        statusCode: isTimeout ? 504 : 503,
        latencyMs,
        status: "DISCONNECTED",
        message: isTimeout
          ? `Connection to EJOIN EIMS (${formattedUrl}) timed out after 6000ms`
          : `Connection to EJOIN EIMS failed: ${err?.message || "Host unreachable"}`,
        details: { error: err?.message, code: err?.code },
      };
    }
  }

  /**
   * Get balance from EJOIN EIMS
   * Spec: GET http://<Ip>:20003/getbalance?account=***&password=***
   */
  async getBalance(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string }
  ): Promise<SupplierBalanceResult> {
    const formattedUrl = this.formatBaseUrl(baseUrl);
    const account = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";

    const url = new URL(`${formattedUrl}/getbalance`);
    url.searchParams.set("account", account);
    url.searchParams.set("password", password);

    try {
      const response = await fetch(url.toString(), {
        method: "GET",
        headers: { "Content-Type": "application/json;charset=utf-8" },
      });

      const json: any = await response.json();
      if (json && json.status === 0) {
        return {
          success: true,
          balance: parseFloat(json.balance) || 0,
          giftBalance: parseFloat(json.gift) || 0,
          currency: "USD",
          rawResponse: json,
        };
      }

      const errorText = EJOIN_ERROR_CODES[json?.status] || `Error status ${json?.status}`;
      return {
        success: false,
        balance: 0,
        currency: "USD",
        rawResponse: json,
        error: errorText,
      };
    } catch (err: any) {
      return {
        success: false,
        balance: 0,
        currency: "USD",
        error: err?.message || "Failed to fetch balance from EJOIN EIMS",
      };
    }
  }

  /**
   * Submit SMS to EJOIN EIMS
   * Spec: POST http://<Ip>:20003/sendsms
   * Body: {"account":"...","password":"...","content":"...","smstype":0,"numbers":"..."}
   */
  async sendSms(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
    payload: SendSmsPayload
  ): Promise<SendSmsResult> {
    const formattedUrl = this.formatBaseUrl(baseUrl);
    const account = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";
    const numbers = Array.isArray(payload.to) ? payload.to.join(",") : payload.to;

    const body: Record<string, any> = {
      account,
      password,
      content: payload.content,
      smstype: payload.smsType || 0,
      numbers,
    };
    if (payload.senderId) {
      body.sender = payload.senderId;
    }
    if (payload.mmsTitle) {
      body.mmstitle = payload.mmsTitle;
    }

    try {
      const response = await fetch(`${formattedUrl}/sendsms`, {
        method: "POST",
        headers: { "Content-Type": "application/json;charset=utf-8" },
        body: JSON.stringify(body),
      });

      const json: any = await response.json();
      if (json && json.status === 0 && json.success > 0) {
        // Response sample: {"status":0,"success":1,"fail":0,"array":[[number, query_id]]}
        const queryId = json.array && json.array[0] ? String(json.array[0][1]) : undefined;
        return {
          success: true,
          statusCode: 200,
          supplierMessageId: queryId,
          rawResponse: json,
        };
      }

      return {
        success: false,
        statusCode: json?.status || 400,
        rawResponse: json,
        errorMessage: EJOIN_ERROR_CODES[json?.status] || `Send failed with status ${json?.status}`,
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 500,
        errorMessage: err?.message || "EJOIN EIMS SMS dispatch network error",
      };
    }
  }

  /**
   * Query delivery status for submitted message IDs
   * Spec: GET http://<Ip>:20003/getreport?account=***&password=***&ids=1,2
   */
  async getReports(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
    queryIds: string[]
  ): Promise<DlrReportItem[]> {
    const formattedUrl = this.formatBaseUrl(baseUrl);
    const account = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";

    const url = new URL(`${formattedUrl}/getreport`);
    url.searchParams.set("account", account);
    url.searchParams.set("password", password);
    url.searchParams.set("ids", queryIds.join(","));

    try {
      const response = await fetch(url.toString(), {
        method: "GET",
        headers: { "Content-Type": "application/json;charset=utf-8" },
      });

      const json: any = await response.json();
      if (json && Array.isArray(json.array)) {
        // Each element: [status query ID, number, sending time, status]
        return json.array.map((item: any[]) => {
          const [id, number, time, status] = item;
          const isDelivered = status === 0 || status === 3; // 0 sent, 3 deliver success
          const statusText = EJOIN_ERROR_CODES[status] || `Status code ${status}`;
          return {
            queryId: id,
            destination: String(number),
            timestamp: String(time),
            status,
            statusText,
            isDelivered,
          };
        });
      }
      return [];
    } catch {
      return [];
    }
  }
}
