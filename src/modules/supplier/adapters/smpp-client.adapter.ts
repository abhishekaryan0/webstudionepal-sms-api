import smpp from "smpp";
import {
  ISupplierAdapter,
  ConnectionTestResult,
  SupplierBalanceResult,
  SendSmsPayload,
  SendSmsResult,
} from "./supplier.adapter.interface.js";

function parseSmppHostPort(baseUrl: string): { host: string; port: number; url: string } {
  const raw = (baseUrl || "").trim();
  const stripped = raw.replace(/^smpp:\/\//i, "").replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  const [hostPart, portPart] = stripped.split(":");
  const host = hostPart || "127.0.0.1";
  const port = portPart ? parseInt(portPart, 10) || 2775 : 2775;
  return { host, port, url: `smpp://${host}:${port}` };
}

export class SmppClientAdapter implements ISupplierAdapter {
  async testConnection(
    baseUrl: string,
    credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<ConnectionTestResult> {
    const startTime = Date.now();
    const systemId = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";

    if (!systemId || !password) {
      return {
        success: false,
        statusCode: 400,
        latencyMs: 0,
        status: "DISCONNECTED",
        message: "SMPP supplier requires system_id (username) and password.",
      };
    }

    const { host, port, url } = parseSmppHostPort(baseUrl);

    return new Promise((resolve) => {
      let settled = false;
      let session: any = null;

      const finish = (result: ConnectionTestResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          session?.close?.();
        } catch {
          // ignore
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          success: false,
          statusCode: 504,
          latencyMs: Date.now() - startTime,
          status: "DISCONNECTED",
          message: `SMPP bind to ${host}:${port} timed out after 8s.`,
        });
      }, 8000);

      try {
        session = smpp.connect({ url, auto_enquire_link_period: 0 });

        session.on("error", (err: any) => {
          finish({
            success: false,
            statusCode: 503,
            latencyMs: Date.now() - startTime,
            status: "DISCONNECTED",
            message: `SMPP socket error (${host}:${port}): ${err?.message || "Connection failed"}`,
          });
        });

        session.on("connect", () => {
          session.bind_transceiver(
            {
              system_id: systemId,
              password,
            },
            (pdu: any) => {
              const latencyMs = Date.now() - startTime;
              if (pdu?.command_status === 0) {
                try {
                  session.unbind(() => {
                    finish({
                      success: true,
                      statusCode: 200,
                      latencyMs,
                      status: "CONNECTED",
                      message: `SMPP bind_transceiver succeeded on ${host}:${port} (system_id=${systemId}).`,
                      details: { host, port, systemId, commandStatus: 0 },
                    });
                  });
                } catch {
                  finish({
                    success: true,
                    statusCode: 200,
                    latencyMs,
                    status: "CONNECTED",
                    message: `SMPP bind_transceiver succeeded on ${host}:${port} (system_id=${systemId}).`,
                    details: { host, port, systemId, commandStatus: 0 },
                  });
                }
              } else {
                finish({
                  success: false,
                  statusCode: 401,
                  latencyMs,
                  status: "DISCONNECTED",
                  message: `SMPP bind rejected with command_status=${pdu?.command_status}`,
                  details: { host, port, systemId, commandStatus: pdu?.command_status },
                });
              }
            },
          );
        });
      } catch (err: any) {
        finish({
          success: false,
          statusCode: 500,
          latencyMs: Date.now() - startTime,
          status: "DISCONNECTED",
          message: `SMPP connection error: ${err?.message || String(err)}`,
        });
      }
    });
  }

  async getBalance(
    _baseUrl: string,
    _credentials: { username?: string; password?: string; apiKey?: string },
  ): Promise<SupplierBalanceResult> {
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
    const systemId = credentials.username || "";
    const password = credentials.password || credentials.apiKey || "";
    if (!systemId || !password) {
      return {
        success: false,
        statusCode: 400,
        errorMessage: "SMPP supplier requires system_id and password.",
      };
    }

    const { host, port, url } = parseSmppHostPort(baseUrl);
    const recipients = Array.isArray(payload.to) ? payload.to : [payload.to];
    const target = String(recipients[0] || "").trim();

    return new Promise((resolve) => {
      let settled = false;
      let session: any = null;

      const finish = (result: SendSmsResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          session?.close?.();
        } catch {
          // ignore
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          success: false,
          statusCode: 504,
          errorMessage: `SMPP submit_sm to ${host}:${port} timed out after 10s.`,
        });
      }, 10000);

      try {
        session = smpp.connect({ url, auto_enquire_link_period: 0 });

        session.on("error", (err: any) => {
          finish({
            success: false,
            statusCode: 503,
            errorMessage: err?.message || "SMPP socket error",
          });
        });

        session.on("connect", () => {
          session.bind_transceiver({ system_id: systemId, password }, (bindPdu: any) => {
            if (bindPdu?.command_status !== 0) {
              finish({
                success: false,
                statusCode: 401,
                errorMessage: `SMPP bind rejected (status=${bindPdu?.command_status})`,
              });
              return;
            }

            session.submit_sm(
              {
                source_addr: payload.senderId || "WEBSTUDIOSMS",
                destination_addr: target,
                short_message: payload.content,
                registered_delivery: 1,
              },
              (submitPdu: any) => {
                const ok = submitPdu?.command_status === 0;
                try {
                  session.unbind(() => {});
                } catch {
                  // ignore
                }
                finish({
                  success: ok,
                  statusCode: ok ? 200 : 502,
                  supplierMessageId: submitPdu?.message_id,
                  rawResponse: submitPdu,
                  errorMessage: ok ? undefined : `SMPP submit_sm failed (status=${submitPdu?.command_status})`,
                });
              },
            );
          });
        });
      } catch (err: any) {
        finish({
          success: false,
          statusCode: 500,
          errorMessage: err?.message || "SMPP dispatch error",
        });
      }
    });
  }
}
