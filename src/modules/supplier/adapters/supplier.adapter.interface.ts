export interface ConnectionTestResult {
  success: boolean;
  statusCode: number;
  latencyMs: number;
  status: "CONNECTED" | "DEGRADED" | "DISCONNECTED";
  message: string;
  details?: Record<string, any>;
}

export interface SupplierBalanceResult {
  success: boolean;
  balance: number;
  giftBalance?: number;
  currency: string;
  rawResponse?: Record<string, any>;
  error?: string;
}

export interface SendSmsPayload {
  to: string | string[];
  content: string;
  senderId?: string;
  smsType?: number;
  mmsTitle?: string;
  templateId?: string;
}

export interface SendSmsResult {
  success: boolean;
  statusCode: number;
  supplierMessageId?: string;
  rawResponse?: Record<string, any>;
  failedNumbers?: string[];
  errorMessage?: string;
}

export interface DlrReportItem {
  queryId: string | number;
  destination: string;
  timestamp: string;
  status: number | string;
  statusText: string;
  isDelivered: boolean;
  cause?: string;
}

export interface ISupplierAdapter {
  testConnection(baseUrl: string, credentials: { username?: string; password?: string; apiKey?: string }): Promise<ConnectionTestResult>;
  getBalance(baseUrl: string, credentials: { username?: string; password?: string; apiKey?: string }): Promise<SupplierBalanceResult>;
  sendSms(baseUrl: string, credentials: { username?: string; password?: string; apiKey?: string }, payload: SendSmsPayload): Promise<SendSmsResult>;
  getReports?(baseUrl: string, credentials: { username?: string; password?: string; apiKey?: string }, queryIds: string[]): Promise<DlrReportItem[]>;
}
