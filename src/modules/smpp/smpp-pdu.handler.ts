import smpp from "smpp";
import type { Session, PDU } from "smpp";
import { smppService } from "./smpp.service.js";
import { smppSessionManager, ActiveSmppSession } from "./smpp-session.manager.js";

function extractClientIp(session: Session): string {
  const socket = (session as any).socket;
  const ip = session.remoteAddress || socket?.remoteAddress || "127.0.0.1";
  if (ip.startsWith("::ffff:")) {
    return ip.replace("::ffff:", "");
  }
  return ip;
}

function decodeBuffer(buf: Buffer, dataCoding?: number): string {
  if (dataCoding === 8) {
    // UCS-2 / UTF-16BE standard SMPP encoding
    const copy = Buffer.from(buf);
    if (copy.length % 2 === 0) {
      copy.swap16();
    }
    return copy.toString("utf16le");
  }
  return buf.toString("utf8");
}

function extractMessageText(pdu: PDU): string {
  // 1. Try message_payload optional TLV (SMPP 3.4 optional parameter)
  if (pdu.message_payload !== undefined && pdu.message_payload !== null) {
    if (Buffer.isBuffer(pdu.message_payload)) {
      return decodeBuffer(pdu.message_payload, pdu.data_coding);
    }
    if (typeof pdu.message_payload === "object") {
      if ("message" in pdu.message_payload) {
        const msg = (pdu.message_payload as any).message;
        if (Buffer.isBuffer(msg)) return decodeBuffer(msg, pdu.data_coding);
        return String(msg || "");
      }
    }
    return String(pdu.message_payload);
  }

  // 2. Try short_message
  if (pdu.short_message !== undefined && pdu.short_message !== null) {
    if (Buffer.isBuffer(pdu.short_message)) {
      return decodeBuffer(pdu.short_message, pdu.data_coding);
    }
    if (typeof pdu.short_message === "object") {
      if ("message" in pdu.short_message) {
        const msg = (pdu.short_message as any).message;
        if (Buffer.isBuffer(msg)) return decodeBuffer(msg, pdu.data_coding);
        return String(msg || "");
      }
      return "";
    }
    return String(pdu.short_message);
  }

  return "";
}

function mapErrorCodeToSmppStatus(errorCodeStr?: string): number {
  switch (errorCodeStr) {
    case "ESME_RINVSYSID":
      return smpp.ESME_RINVSYSID;
    case "ESME_RINVPASWD":
      return smpp.ESME_RINVPASWD;
    case "ESME_RALYBND":
      return smpp.ESME_RALYBND;
    case "ESME_RINVBNDSTS":
      return smpp.ESME_RINVBNDSTS;
    default:
      return smpp.ESME_RBINDFAIL;
  }
}

export function attachSessionHandlers(session: Session): void {
  const clientIp = extractClientIp(session);
  let boundSession: ActiveSmppSession | null = null;

  // 1. Bind Handlers (Transceiver, Transmitter, Receiver)
  const handleBind = async (
    pdu: PDU,
    bindType: "TRANSMITTER" | "RECEIVER" | "TRANSCEIVER"
  ) => {
    const systemId = (pdu.system_id || "").trim();
    const password = pdu.password || "";

    console.log(`[SMPP] Inbound ${bindType} bind attempt from ${clientIp} for systemId='${systemId}'`);

    const authResult = await smppService.verifyBind(
      systemId,
      password,
      clientIp,
      bindType
    );

    if (!authResult.success || !authResult.account || !authResult.customer) {
      const status = mapErrorCodeToSmppStatus(authResult.errorCode);
      console.warn(`[SMPP] Bind REJECTED for systemId='${systemId}' from ${clientIp}: status=0x${status.toString(16)} (${status}) reason=${authResult.reason}`);
      session.send(pdu.response({ command_status: status }));
      setTimeout(() => session.close(), 100);
      return;
    }

    try {
      boundSession = await smppSessionManager.registerSession({
        session,
        smppAccountId: authResult.account.id,
        customerId: authResult.customer.id,
        systemId: authResult.account.systemId,
        remoteIp: clientIp,
        bindType,
        tpsLimit: authResult.account.tpsLimit || 50,
      });

      console.log(`[SMPP] Bind SUCCESS for systemId='${systemId}' (${bindType}) session=${boundSession.sessionIdentifier}`);

      session.send(
        pdu.response({
          command_status: smpp.ESME_ROK,
          system_id: "WEBSTUDIOSMS",
        })
      );
    } catch (err: any) {
      console.error(`[SMPP] Session registration error for systemId='${systemId}': ${err.message}`);
      session.send(pdu.response({ command_status: smpp.ESME_RSYSERR }));
      session.close();
    }
  };

  session.on("bind_transceiver", (pdu) => void handleBind(pdu, "TRANSCEIVER"));
  session.on("bind_transmitter", (pdu) => void handleBind(pdu, "TRANSMITTER"));
  session.on("bind_receiver", (pdu) => void handleBind(pdu, "RECEIVER"));

  // 2. Submit SM (Outbound SMS Ingress)
  session.on("submit_sm", async (pdu: PDU) => {
    if (!boundSession) {
      console.warn(`[SMPP] submit_sm received on UNBOUND socket from ${clientIp}`);
      session.send(pdu.response({ command_status: smpp.ESME_RINVBNDSTS }));
      return;
    }

    if (boundSession.bindType === "RECEIVER") {
      console.warn(`[SMPP] submit_sm REJECTED: bindType is RECEIVER for ${boundSession.systemId}`);
      session.send(pdu.response({ command_status: smpp.ESME_RINVBNDSTS }));
      return;
    }

    // TPS Throttle Check
    if (!smppSessionManager.consumeTps(boundSession.sessionIdentifier)) {
      console.warn(`[SMPP] submit_sm THROTTLED: TPS exceeded for ${boundSession.systemId}`);
      session.send(pdu.response({ command_status: smpp.ESME_RTHROTTLED }));
      return;
    }

    const messageText = extractMessageText(pdu);
    const sourceAddr = (pdu.source_addr || "").trim();
    const destinationAddr = (pdu.destination_addr || "").trim();
    const dataCoding = pdu.data_coding || 0;
    const esmClass = pdu.esm_class || 0;

    console.log(
      `[SMPP] submit_sm received | account=${boundSession.systemId} | src='${sourceAddr}' (TON:${pdu.source_addr_ton || 0}) | dst='${destinationAddr}' (TON:${pdu.dest_addr_ton || 0}) | len=${messageText.length} | dcs=${dataCoding} | esm=${esmClass}`
    );

    try {
      const result = await smppService.processSmppSubmit({
        smppAccountId: boundSession.smppAccountId,
        customerId: boundSession.customerId,
        sourceAddr,
        destinationAddr,
        sourceAddrTon: pdu.source_addr_ton,
        sourceAddrNpi: pdu.source_addr_npi,
        destAddrTon: pdu.dest_addr_ton,
        destAddrNpi: pdu.dest_addr_npi,
        messageText,
        registeredDelivery: pdu.registered_delivery || 0,
        esmClass,
        dataCoding,
        clientIp,
      });

      if (result.success && result.messageId) {
        console.log(
          `[SMPP] submit_sm ACCEPTED | id=${result.messageId} | account=${boundSession.systemId} | dst='${destinationAddr}' | status=ESME_ROK (0x0)`
        );
        session.send(
          pdu.response({
            command_status: smpp.ESME_ROK,
            message_id: result.messageId,
          })
        );
      } else {
        const statusCode = result.errorCode || smpp.ESME_RSUBMITFAIL;
        console.warn(
          `[SMPP] submit_sm REJECTED | account=${boundSession.systemId} | src='${sourceAddr}' | dst='${destinationAddr}' | status=0x${statusCode.toString(16)} (${statusCode}) | reason=${result.reason}`
        );
        session.send(pdu.response({ command_status: statusCode }));
      }
    } catch (err: any) {
      console.error(`[SMPP] submit_sm internal error: ${err.message}`);
      session.send(pdu.response({ command_status: smpp.ESME_RSYSERR }));
    }
  });

  // 3. Heartbeat / Keep-alive
  session.on("enquire_link", (pdu: PDU) => {
    session.send(pdu.response({ command_status: smpp.ESME_ROK }));
  });

  // 4. Unbind
  session.on("unbind", (pdu: PDU) => {
    console.log(`[SMPP] Client requested unbind for session=${boundSession?.sessionIdentifier || "unknown"}`);
    session.send(pdu.response({ command_status: smpp.ESME_ROK }));
    if (boundSession) {
      smppSessionManager.unregisterSession(boundSession.sessionIdentifier, "CLIENT_UNBIND");
      boundSession = null;
    }
    session.close();
  });

  // 5. Cleanup on Close or Error
  session.on("close", () => {
    if (boundSession) {
      console.log(`[SMPP] Socket closed for session=${boundSession.sessionIdentifier}`);
      smppSessionManager.unregisterSession(boundSession.sessionIdentifier, "SOCKET_CLOSED");
      boundSession = null;
    }
  });

  session.on("error", (err: Error) => {
    if (boundSession) {
      console.warn(`[SMPP] Socket error on session=${boundSession.sessionIdentifier}: ${err.message}`);
      smppSessionManager.unregisterSession(boundSession.sessionIdentifier, `SOCKET_ERROR: ${err.message}`);
      boundSession = null;
    }
  });
}
