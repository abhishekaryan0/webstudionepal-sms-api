import {
  ISupplierAdapter,
  ConnectionTestResult,
  SupplierBalanceResult,
  SendSmsPayload,
  SendSmsResult,
} from "./supplier.adapter.interface.js";

const QUICKCONNECT_AUTH_URL = "https://app.quickconnect.biz/api/api/v1/login";

export class QuickConnectAdapter implements ISupplierAdapter {
  private extractOtpDigits(rawContent: string): string | undefined {
    const trimmed = (rawContent || "").trim();
    const compactDigits = trimmed.replace(/[\[\]\s-]/g, "");
    if (/^\d{4,8}$/.test(compactDigits)) return compactDigits;
    if (trimmed.length <= 60) return trimmed.match(/\b(\d{4,8})\b/)?.[1];
    return undefined;
  }

  private formatMessageWithTemplate(rawContent: string): string {
    const trimmed = (rawContent || "").trim();
    const otpMatch = this.extractOtpDigits(trimmed);

    if (!otpMatch) {
      return trimmed;
    }

    return `Your OTP for login is ${otpMatch}.It is valid for 2 minutes.Do not share it with anyone.`;
  }

  private normalizeApiToken(rawToken?: string): string {
    const token = (rawToken || "").trim();
    if (!token) return "";
    // Fix bcrypt-style tokens where leading '$' signs were stripped (e.g. "2y10$..." -> "$2y$10$...")
    if (/^2y\d{2}\$/.test(token)) {
      return `$2y$${token.slice(2)}`;
    }
    return token;
  }

  private formatMessagingUrl(baseUrl: string, path: string): string {
    const cleanBase = (baseUrl || "https://api.quickconnect.biz").trim().replace(/\/+$/, "");
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    return `${cleanBase}${cleanPath}`;
  }

  private async loginForBearerToken(mobile: string, password: string): Promise<{ token?: string; error?: string; statusCode: number }> {
    try {
      const response = await fetch(QUICKCONNECT_AUTH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          mobile,
          password,
          source: "mobile",
        }),
      });

      const data: any = await response.json().catch(() => ({}));
      const token =
        data?.access_token ||
        data?.token ||
        data?.data?.access_token ||
        data?.data?.token;

      if (response.ok && token) {
        return { token: String(token), statusCode: response.status };
      }

      return {
        statusCode: response.status,
        error: data?.message || data?.error || `QuickConnect login returned HTTP ${response.status}`,
      };
    } catch (err: any) {
      return {
        statusCode: 500,
        error: err?.message || "QuickConnect login request failed",
      };
    }
  }

  async testConnection(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<ConnectionTestResult> {
    const startTime = Date.now();
    const apiToken = this.normalizeApiToken(credentials.apiKey);

    if (!apiToken) {
      return {
        success: false,
        statusCode: 400,
        latencyMs: 0,
        status: "DISCONNECTED",
        message: "QuickConnect requires a static Api-Token.",
      };
    }

    if (credentials.username && credentials.password) {
      const auth = await this.loginForBearerToken(credentials.username, credentials.password);
      const latencyMs = Date.now() - startTime;
      if (auth.token) {
        return {
          success: true,
          statusCode: 200,
          latencyMs,
          status: "CONNECTED",
          message: "QuickConnect Api-Token and Bearer login verified.",
        };
      }
      return {
        success: false,
        statusCode: auth.statusCode,
        latencyMs,
        status: "DISCONNECTED",
        message: auth.error || "QuickConnect Bearer login failed.",
      };
    }

    // Only static Api-Token configured: verify endpoint reachability
    try {
      const endpoint = this.formatMessagingUrl(baseUrl, "/v3/messaging");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Api-Token": apiToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "{}",
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const latencyMs = Date.now() - startTime;

      if (response.status < 500) {
        return {
          success: false,
          statusCode: response.status,
          latencyMs,
          status: "DEGRADED",
          message:
            "QuickConnect endpoint is reachable and Api-Token is saved, but mobile + password are required to generate the Bearer Access Token.",
        };
      }

      return {
        success: false,
        statusCode: response.status,
        latencyMs,
        status: "DISCONNECTED",
        message: `QuickConnect returned HTTP ${response.status}.`,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err?.name === "AbortError";
      return {
        success: false,
        statusCode: isTimeout ? 504 : 500,
        latencyMs,
        status: "DISCONNECTED",
        message: isTimeout ? "QuickConnect timed out after 8s" : `Connection failed: ${err.message}`,
      };
    }
  }

  async getBalance(
    _baseUrl: string,
    _credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<SupplierBalanceResult> {
    // QuickConnect v3 API does not expose a balance endpoint in the provided documentation
    return {
      success: true,
      balance: 0,
      currency: "NPR",
    };
  }

  async sendSms(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
    payload: SendSmsPayload,
  ): Promise<SendSmsResult> {
    const apiToken = this.normalizeApiToken(credentials.apiKey);
    if (!apiToken) {
      return {
        success: false,
        statusCode: 400,
        errorMessage: "Missing QuickConnect Api-Token",
      };
    }

    if (!credentials.username || !credentials.password) {
      return {
        success: false,
        statusCode: 400,
        errorMessage: "QuickConnect requires mobile (username) and password to obtain a Bearer token.",
      };
    }

    const auth = await this.loginForBearerToken(credentials.username, credentials.password);
    if (!auth.token) {
      return {
        success: false,
        statusCode: auth.statusCode,
        errorMessage: auth.error || "QuickConnect authentication failed",
      };
    }

    try {
      const endpoint = this.formatMessagingUrl(baseUrl, "/v3/messaging");
      const numbers = Array.isArray(payload.to) ? payload.to : [payload.to];
      const otpDigits = this.extractOtpDigits(payload.content);
      const authTemplateId = (
        payload.templateId ||
        process.env.QUICKCONNECT_AUTH_TEMPLATE_ID ||
        "20261218144539772"
      ).trim();

      const body =
        authTemplateId && otpDigits
          ? {
              template_id: authTemplateId,
              recipients: numbers.map((mobile) => ({
                mobile: String(mobile).trim().replace(/^\+?977(?=\d{10}$)/, ""),
                postData: {
                  otp: otpDigits,
                  minutes: "2 minutes",
                },
              })),
            }
          : {
              message: this.formatMessageWithTemplate(payload.content),
              recipients: numbers.map((mobile) => ({
                mobile: String(mobile).trim().replace(/^\+?977(?=\d{10}$)/, ""),
                postData: {},
              })),
            };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Api-Token": apiToken,
          Authorization: `Bearer ${auth.token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      });

      const data: any = await response.json().catch(() => ({}));
      return {
        success: response.ok,
        statusCode: response.status,
        supplierMessageId:
          (typeof data?.data === "string" ? data.data : data?.data?.id) ||
          data?.id ||
          data?.message_id,
        rawResponse: data,
        errorMessage: response.ok ? undefined : data?.message || data?.error || `QuickConnect HTTP ${response.status}`,
      };
    } catch (err: any) {
      return {
        success: false,
        statusCode: 500,
        errorMessage: err?.message || "QuickConnect send failed",
      };
    }
  }
}
