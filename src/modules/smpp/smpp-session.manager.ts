import type smpp from "smpp";
import { prisma } from "../../lib/prisma.js";

export interface ActiveSmppSession {
  sessionIdentifier: string;
  dbSessionId: string;
  session: smpp.Session;
  smppAccountId: string;
  customerId: string;
  systemId: string;
  remoteIp: string;
  bindType: "TRANSMITTER" | "RECEIVER" | "TRANSCEIVER";
  connectedAt: Date;
  lastActivityAt: Date;
  tpsLimit: number;
  tokens: number;
  lastTokenRefill: number;
}

export class SmppSessionManager {
  private sessions: Map<string, ActiveSmppSession> = new Map();
  private accountSessions: Map<string, Set<string>> = new Map();
  private customerSessions: Map<string, Set<string>> = new Map();
  private listening = false;

  setListening(val: boolean): void {
    this.listening = val;
  }

  isListening(): boolean {
    return this.listening;
  }

  /**
   * Register a newly bound SMPP session in-memory and in PostgreSQL
   */
  async registerSession(params: {
    session: smpp.Session;
    smppAccountId: string;
    customerId: string;
    systemId: string;
    remoteIp: string;
    bindType: "TRANSMITTER" | "RECEIVER" | "TRANSCEIVER";
    tpsLimit: number;
  }): Promise<ActiveSmppSession> {
    const sessionIdentifier = `SMPP-SESS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    // Create session record in PostgreSQL
    const dbSession = await prisma.customerSmppSession.create({
      data: {
        smppAccountId: params.smppAccountId,
        sessionIdentifier,
        remoteIp: params.remoteIp,
        bindType: params.bindType,
        sessionStatus: "BOUND",
      },
    });

    // Update account lastConnectedAt
    await prisma.customerSmppAccount.update({
      where: { id: params.smppAccountId },
      data: { lastConnectedAt: new Date() },
    }).catch(() => {});

    const activeSession: ActiveSmppSession = {
      sessionIdentifier,
      dbSessionId: dbSession.id,
      session: params.session,
      smppAccountId: params.smppAccountId,
      customerId: params.customerId,
      systemId: params.systemId,
      remoteIp: params.remoteIp,
      bindType: params.bindType,
      connectedAt: new Date(),
      lastActivityAt: new Date(),
      tpsLimit: Math.max(1, params.tpsLimit),
      tokens: Math.max(1, params.tpsLimit),
      lastTokenRefill: Date.now(),
    };

    this.sessions.set(sessionIdentifier, activeSession);

    // Track by account
    if (!this.accountSessions.has(params.smppAccountId)) {
      this.accountSessions.set(params.smppAccountId, new Set());
    }
    this.accountSessions.get(params.smppAccountId)!.add(sessionIdentifier);

    // Track by customer
    if (!this.customerSessions.has(params.customerId)) {
      this.customerSessions.set(params.customerId, new Set());
    }
    this.customerSessions.get(params.customerId)!.add(sessionIdentifier);

    return activeSession;
  }

  /**
   * Unregister an SMPP session on disconnect/unbind/error
   */
  async unregisterSession(sessionIdentifier: string, reason = "CLIENT_DISCONNECTED"): Promise<void> {
    const active = this.sessions.get(sessionIdentifier);
    if (!active) return;

    this.sessions.delete(sessionIdentifier);

    // Remove from account tracking
    const accountSet = this.accountSessions.get(active.smppAccountId);
    if (accountSet) {
      accountSet.delete(sessionIdentifier);
      if (accountSet.size === 0) this.accountSessions.delete(active.smppAccountId);
    }

    // Remove from customer tracking
    const customerSet = this.customerSessions.get(active.customerId);
    if (customerSet) {
      customerSet.delete(sessionIdentifier);
      if (customerSet.size === 0) this.customerSessions.delete(active.customerId);
    }

    // Update session status in PostgreSQL
    await prisma.customerSmppSession.update({
      where: { id: active.dbSessionId },
      data: {
        sessionStatus: "DISCONNECTED",
        disconnectedAt: new Date(),
        disconnectReason: reason,
      },
    }).catch(() => {});
  }

  /**
   * Find an active session by identifier
   */
  getSession(sessionIdentifier: string): ActiveSmppSession | undefined {
    return this.sessions.get(sessionIdentifier);
  }

  /**
   * Check and consume TPS limit using token-bucket algorithm
   * Returns true if request is permitted, false if throttled
   */
  consumeTps(sessionIdentifier: string): boolean {
    const active = this.sessions.get(sessionIdentifier);
    if (!active) return true;

    active.lastActivityAt = new Date();
    const now = Date.now();
    const elapsedMs = now - active.lastTokenRefill;

    // Refill tokens based on elapsed time (tpsLimit per 1000ms)
    const tokensToAdd = (elapsedMs / 1000) * active.tpsLimit;
    if (tokensToAdd > 0) {
      active.tokens = Math.min(active.tpsLimit * 1.5, active.tokens + tokensToAdd);
      active.lastTokenRefill = now;
    }

    if (active.tokens >= 1) {
      active.tokens -= 1;
      return true;
    }

    return false; // Throttled
  }

  getActiveDlrCustomerIds(): string[] {
    const ids = new Set<string>();
    for (const s of this.sessions.values()) {
      if ((s.bindType === "RECEIVER" || s.bindType === "TRANSCEIVER") && !s.session.closed) {
        ids.add(s.customerId);
      }
    }
    return Array.from(ids);
  }

  /**
   * Find an active session suitable for delivering DLR (RECEIVER or TRANSCEIVER)
   */
  findDlrSession(customerId: string, smppAccountId?: string | null): ActiveSmppSession | undefined {
    // 1. Try matching the exact SMPP account if provided
    if (smppAccountId) {
      const sessIds = this.accountSessions.get(smppAccountId);
      if (sessIds && sessIds.size > 0) {
        for (const sid of sessIds) {
          const s = this.sessions.get(sid);
          if (s && (s.bindType === "RECEIVER" || s.bindType === "TRANSCEIVER") && !s.session.closed) {
            return s;
          }
        }
      }
    }

    // 2. Fall back to any active session for the customer
    const customerSessIds = this.customerSessions.get(customerId);
    if (customerSessIds && customerSessIds.size > 0) {
      for (const sid of customerSessIds) {
        const s = this.sessions.get(sid);
        if (s && (s.bindType === "RECEIVER" || s.bindType === "TRANSCEIVER") && !s.session.closed) {
          return s;
        }
      }
    }

    return undefined;
  }

  /**
   * Get active connection count
   */
  getActiveConnectionsCount(): number {
    return this.sessions.size;
  }

  /**
   * Close all sessions gracefully during server shutdown
   */
  async closeAllSessions(reason = "SERVER_SHUTDOWN"): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    for (const sid of sessionIds) {
      const active = this.sessions.get(sid);
      if (active) {
        try {
          if (!active.session.closed) {
            active.session.unbind();
            active.session.close();
          }
        } catch {
          // Socket already closed
        }
        await this.unregisterSession(sid, reason);
      }
    }
  }
}

export const smppSessionManager = new SmppSessionManager();
