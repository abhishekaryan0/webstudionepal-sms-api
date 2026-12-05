import "dotenv/config";
import smpp from "smpp";
import bcrypt from "bcrypt";
import { prisma } from "../src/lib/prisma.js";
import { attachSessionHandlers } from "../src/modules/smpp/smpp-pdu.handler.js";
import { smppSessionManager } from "../src/modules/smpp/smpp-session.manager.js";
import { smppService } from "../src/modules/smpp/smpp.service.js";

const TEST_PORT = 2776;
const TEST_HOST = "127.0.0.1";
const TEST_SYSTEM_ID = "smpp_test_esme";
const TEST_PASSWORD = "SecretPassword123!";

async function main() {
  console.log("==================================================================");
  console.log("   WEBSTUDIOSMS: END-TO-END SMPP v3.4 SERVER INTEGRATION TEST    ");
  console.log("==================================================================");

  // 1. Prepare Database: Customer, Wallet, SMPP Account
  console.log("\n[SETUP] Preparing database test fixtures...");
  let customer = await prisma.customer.findFirst({
    where: { customerCode: "CUST-ARYAN-01" },
    include: { wallet: true },
  });

  if (!customer) {
    customer = await prisma.customer.findFirst({
      where: { accountStatus: "ACTIVE" },
      include: { wallet: true },
    });
  }

  if (!customer) {
    throw new Error("No active customer found in database to attach SMPP account!");
  }

  console.log(` -> Selected Customer: ${customer.displayName} (${customer.customerCode})`);

  // Ensure customer wallet has funds
  if (!customer.wallet) {
    await prisma.customerWallet.create({
      data: {
        customerId: customer.id,
        balance: 100.0,
        currency: "USD",
      },
    });
  } else if (Number(customer.wallet.balance) < 10) {
    await prisma.customerWallet.update({
      where: { id: customer.wallet.id },
      data: { balance: 100.0 },
    });
  }

  // Find or create test SMPP account
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 12);
  let smppAccount = await prisma.customerSmppAccount.findFirst({
    where: { systemId: TEST_SYSTEM_ID },
  });

  if (!smppAccount) {
    smppAccount = await prisma.customerSmppAccount.create({
      data: {
        customerId: customer.id,
        accountName: "Integration Test ESME",
        accountCode: `SMPP-${customer.customerCode}-TEST`,
        systemId: TEST_SYSTEM_ID,
        passwordHash,
        passwordPrefix: TEST_PASSWORD.slice(0, 3),
        accountStatus: "ACTIVE",
        bindTransceiverEnabled: true,
        bindTransmitterEnabled: true,
        bindReceiverEnabled: true,
        maxSessions: 5,
        tpsLimit: 100,
        ipWhitelistEnabled: false,
        mtEnabled: true,
        dlrEnabled: true,
      },
    });
    console.log(` -> Created test SMPP account: system_id=${TEST_SYSTEM_ID}`);
  } else {
    await prisma.customerSmppAccount.update({
      where: { id: smppAccount.id },
      data: {
        passwordHash,
        accountStatus: "ACTIVE",
        bindTransceiverEnabled: true,
        bindTransmitterEnabled: true,
        bindReceiverEnabled: true,
        ipWhitelistEnabled: false,
        mtEnabled: true,
        dlrEnabled: true,
      },
    });
    console.log(` -> Reused test SMPP account: system_id=${TEST_SYSTEM_ID}`);
  }

  // Ensure an approved Sender ID exists for customer Aryan in BD
  let testSender = await prisma.senderId.findFirst({
    where: { senderId: "WEBSTUDIOSMS", countryCode: "BD" },
  });
  if (!testSender) {
    testSender = await prisma.senderId.create({
      data: {
        senderId: "WEBSTUDIOSMS",
        displayName: "WebstudioSMS Default",
        countryCode: "BD",
        senderType: "ALPHANUMERIC",
        approvalStatus: "APPROVED",
        operationalStatus: "ACTIVE",
        isTest: false,
        isProductionEligible: true,
      },
    });
  } else {
    await prisma.senderId.update({
      where: { id: testSender.id },
      data: {
        approvalStatus: "APPROVED",
        operationalStatus: "ACTIVE",
      },
    });
  }

  const assignment = await prisma.senderIdCustomerAssignment.findFirst({
    where: { senderIdId: testSender.id, customerId: customer.id },
  });
  if (!assignment) {
    await prisma.senderIdCustomerAssignment.create({
      data: {
        senderIdId: testSender.id,
        customerId: customer.id,
        assignmentStatus: "ACTIVE",
      },
    });
  }
  console.log(` -> Ensured approved Sender ID WEBSTUDIOSMS for customer in country BD`);

  // 2. Start SMPP TCP Server on Test Port
  console.log(`\n[DAEMON] Starting test SMPP daemon on ${TEST_HOST}:${TEST_PORT}...`);
  const server = smpp.createServer((session) => {
    attachSessionHandlers(session);
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(TEST_PORT, TEST_HOST, () => {
      smppSessionManager.setListening(true);
      console.log(` -> Test SMPP Daemon listening on port ${TEST_PORT}`);
      resolve();
    });
    server.on("error", reject);
  });

  let testsPassed = 0;
  let testsTotal = 0;

  // Helper function to create smpp client session
  const createClientSession = (): smpp.Session => {
    return smpp.connect({
      host: TEST_HOST,
      port: TEST_PORT,
    });
  };

  try {
    // -------------------------------------------------------------
    // TEST 1: Reject Bind with Invalid System ID
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 1] Testing bind rejection with non-existent system_id...");
    await new Promise<void>((resolve, reject) => {
      const client = createClientSession();
      client.on("connect", () => {
        client.bind_transceiver(
          {
            system_id: "non_existent_system_id_xyz",
            password: "SomePassword",
          },
          (pdu) => {
            if (pdu.command_status === smpp.ESME_RINVSYSID || pdu.command_status !== smpp.ESME_ROK) {
              console.log(` -> PASSED: Non-existent system_id rejected with status 0x${pdu.command_status.toString(16)}`);
              testsPassed++;
              client.close();
              resolve();
            } else {
              client.close();
              reject(new Error(`Expected rejection but received command_status 0x${pdu.command_status.toString(16)}`));
            }
          }
        );
      });
      client.on("error", () => {}); // socket will close on reject
    });

    // -------------------------------------------------------------
    // TEST 2: Reject Bind with Invalid Password
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 2] Testing bind rejection with incorrect password...");
    await new Promise<void>((resolve, reject) => {
      const client = createClientSession();
      client.on("connect", () => {
        client.bind_transceiver(
          {
            system_id: TEST_SYSTEM_ID,
            password: "WrongPassword123!",
          },
          (pdu) => {
            if (pdu.command_status === smpp.ESME_RINVPASWD || pdu.command_status !== smpp.ESME_ROK) {
              console.log(` -> PASSED: Wrong password rejected with status 0x${pdu.command_status.toString(16)}`);
              testsPassed++;
              client.close();
              resolve();
            } else {
              client.close();
              reject(new Error(`Expected rejection but received command_status 0x${pdu.command_status.toString(16)}`));
            }
          }
        );
      });
      client.on("error", () => {});
    });

    // -------------------------------------------------------------
    // TEST 3: Successful bind_transceiver with Valid Credentials
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 3] Testing successful bind_transceiver...");
    let activeClient: smpp.Session;
    await new Promise<void>((resolve, reject) => {
      activeClient = createClientSession();
      activeClient.on("connect", () => {
        activeClient.bind_transceiver(
          {
            system_id: TEST_SYSTEM_ID,
            password: TEST_PASSWORD,
            interface_version: 0x34,
          },
          (pdu) => {
            if (pdu.command_status === smpp.ESME_ROK) {
              console.log(` -> PASSED: Bind succeeded with ESME_ROK. System ID: ${pdu.system_id}`);
              testsPassed++;
              resolve();
            } else {
              reject(new Error(`Bind failed with status: 0x${pdu.command_status.toString(16)}`));
            }
          }
        );
      });
      activeClient.on("error", reject);
    });

    // Verify session in SessionManager
    console.log(` -> Active In-Memory Sessions Count: ${smppSessionManager.getActiveConnectionsCount()}`);
    if (smppSessionManager.getActiveConnectionsCount() < 1) {
      throw new Error("Active session was not registered in smppSessionManager!");
    }

    // Verify session record in PostgreSQL
    const dbSession = await prisma.customerSmppSession.findFirst({
      where: {
        smppAccountId: smppAccount.id,
        sessionStatus: "BOUND",
      },
    });
    console.log(` -> Verified PostgreSQL Session Record: ID=${dbSession?.sessionIdentifier}, Status=${dbSession?.sessionStatus}`);
    if (!dbSession) {
      throw new Error("PostgreSQL session record not found or not in BOUND state!");
    }

    // -------------------------------------------------------------
    // TEST 4: Enquire Link (Keep-alive Heartbeat)
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 4] Testing enquire_link heartbeat...");
    await new Promise<void>((resolve, reject) => {
      activeClient.enquire_link((pdu) => {
        if (pdu.command_status === smpp.ESME_ROK) {
          console.log(` -> PASSED: enquire_link responded with ESME_ROK (0x0)`);
          testsPassed++;
          resolve();
        } else {
          reject(new Error(`enquire_link failed with status: 0x${pdu.command_status.toString(16)}`));
        }
      });
    });

    // -------------------------------------------------------------
    // TEST 5: submit_sm (Outbound SMS Submission)
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 5] Testing submit_sm message submission...");
    let submittedMsgId = "";
    await new Promise<void>((resolve, reject) => {
      activeClient.submit_sm(
        {
          source_addr: "WEBSTUDIOSMS",
          destination_addr: "8801700000001",
          short_message: "Hello WebstudioSMS SMPP Production Engine!",
          registered_delivery: 1,
        },
        async (pdu) => {
          if (pdu.command_status === smpp.ESME_ROK && pdu.message_id) {
            submittedMsgId = pdu.message_id;
            console.log(` -> PASSED: submit_sm accepted! Assigned Message ID: ${submittedMsgId}`);
            testsPassed++;
            resolve();
          } else {
            reject(new Error(`submit_sm failed with status 0x${pdu.command_status.toString(16)}`));
          }
        }
      );
    });

    // Verify CustomerMessage in PostgreSQL
    const createdMsg = await prisma.customerMessage.findUnique({
      where: { messageId: submittedMsgId },
    });
    console.log(` -> Verified Database Message: ID=${createdMsg?.messageId}, Recipient=${createdMsg?.recipient}, Status=${createdMsg?.status}`);
    if (!createdMsg) {
      throw new Error(`CustomerMessage ${submittedMsgId} was not written to database!`);
    }

    // -------------------------------------------------------------
    // TEST 6: Reject submit_sm with Empty Payload
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 6] Testing submit_sm rejection with empty message content...");
    await new Promise<void>((resolve, reject) => {
      activeClient.submit_sm(
        {
          source_addr: "WEBSTUDIOSMS",
          destination_addr: "8801700000001",
          short_message: "",
        },
        (pdu) => {
          if (pdu.command_status === smpp.ESME_RINVMSGLEN) {
            console.log(` -> PASSED: Empty payload rejected with ESME_RINVMSGLEN (0x01)`);
            testsPassed++;
            resolve();
          } else {
            reject(new Error(`Expected ESME_RINVMSGLEN (0x01) but got 0x${pdu.command_status.toString(16)}`));
          }
        }
      );
    });

    // -------------------------------------------------------------
    // TEST 6b: submit_sm with Numeric MSISDN Sender (EIMS Gateway Style)
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 6b] Testing submit_sm with Numeric MSISDN Sender (EIMS Style)...");
    await new Promise<void>((resolve, reject) => {
      activeClient.submit_sm(
        {
          source_addr: "8801700000000",
          source_addr_ton: 1, // International
          destination_addr: "8801700000001",
          dest_addr_ton: 1,
          short_message: "Numeric originator SMS test from GSM gateway",
        },
        (pdu) => {
          if (pdu.command_status === smpp.ESME_ROK && pdu.message_id) {
            console.log(` -> PASSED: Numeric sender accepted! Assigned ID: ${pdu.message_id}`);
            testsPassed++;
            resolve();
          } else {
            reject(new Error(`Expected ESME_ROK but got 0x${pdu.command_status.toString(16)}`));
          }
        }
      );
    });

    // -------------------------------------------------------------
    // TEST 6c: Reject submit_sm with Invalid Destination Phone
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 6c] Testing submit_sm rejection with invalid destination phone...");
    await new Promise<void>((resolve, reject) => {
      activeClient.submit_sm(
        {
          source_addr: "WEBSTUDIOSMS",
          destination_addr: "123", // too short
          short_message: "Short destination test",
        },
        (pdu) => {
          if (pdu.command_status === smpp.ESME_RINVDSTADR) {
            console.log(` -> PASSED: Invalid destination rejected with ESME_RINVDSTADR (0x0B)`);
            testsPassed++;
            resolve();
          } else {
            reject(new Error(`Expected ESME_RINVDSTADR (0x0B) but got 0x${pdu.command_status.toString(16)}`));
          }
        }
      );
    });

    // -------------------------------------------------------------
    // TEST 6d: Reject submit_sm with Malformed Sender ID
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 6d] Testing submit_sm rejection with malformed sender ID...");
    await new Promise<void>((resolve, reject) => {
      activeClient.submit_sm(
        {
          source_addr: "THIS_SENDER_IS_WAY_TOO_LONG_FOR_SMPP",
          destination_addr: "8801700000001",
          short_message: "Malformed sender test",
        },
        (pdu) => {
          if (pdu.command_status === smpp.ESME_RINVSRCADR) {
            console.log(` -> PASSED: Malformed sender rejected with ESME_RINVSRCADR (0x0A / 10)`);
            testsPassed++;
            resolve();
          } else {
            reject(new Error(`Expected ESME_RINVSRCADR (0x0A / 10) but got 0x${pdu.command_status.toString(16)}`));
          }
        }
      );
    });

    // -------------------------------------------------------------
    // TEST 7: DLR Delivery via deliver_sm
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 7] Testing DLR delivery to client session via deliver_sm...");
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Timeout waiting for deliver_sm DLR packet from server"));
      }, 5000);

      activeClient.on("deliver_sm", (pdu) => {
        clearTimeout(timeout);
        const receiptText = typeof pdu.short_message === "object" ? pdu.short_message?.message : String(pdu.short_message || "");
        console.log(` -> Received deliver_sm PDU: esm_class=0x${pdu.esm_class?.toString(16)}, receipt="${receiptText}"`);

        // Send deliver_sm_resp
        activeClient.send(pdu.response({ command_status: smpp.ESME_ROK }));

        if (pdu.esm_class === 0x04 && receiptText.includes("stat:DELIVRD")) {
          console.log(` -> PASSED: DLR receipt verified with SMSC format and stat:DELIVRD!`);
          testsPassed++;
          resolve();
        } else {
          reject(new Error(`DLR receipt missing esm_class 0x04 or stat:DELIVRD`));
        }
      });

      // Dispatch DLR from server
      smppService.dispatchDlr({
        messageId: submittedMsgId,
        recipient: "8801700000001",
        status: "DELIVERED",
      }).then((dispatched) => {
        console.log(` -> smppService.dispatchDlr() result: ${dispatched}`);
      });
    });

    // -------------------------------------------------------------
    // TEST 8: Unbind and Session Cleanup
    // -------------------------------------------------------------
    testsTotal++;
    console.log("\n[TEST 8] Testing clean session unbind and teardown...");
    await new Promise<void>((resolve, reject) => {
      activeClient.unbind((pdu) => {
        if (pdu.command_status === smpp.ESME_ROK) {
          console.log(` -> PASSED: Unbind succeeded with ESME_ROK`);
          testsPassed++;
          activeClient.close();
          resolve();
        } else {
          reject(new Error(`Unbind failed with status: 0x${pdu.command_status.toString(16)}`));
        }
      });
    });

    // Verify session updated in PostgreSQL to DISCONNECTED
    await new Promise((r) => setTimeout(r, 200));
    const disconnectedSession = await prisma.customerSmppSession.findUnique({
      where: { id: dbSession!.id },
    });
    console.log(` -> Database Session Status after unbind: ${disconnectedSession?.sessionStatus}, Reason: ${disconnectedSession?.disconnectReason}`);
    if (disconnectedSession?.sessionStatus !== "DISCONNECTED") {
      throw new Error("Session status was not updated to DISCONNECTED in database!");
    }

    console.log("\n==================================================================");
    console.log(`   ALL TESTS PASSED! (${testsPassed}/${testsTotal})`);
    console.log("==================================================================");
  } finally {
    smppSessionManager.setListening(false);
    await smppSessionManager.closeAllSessions("TEST_COMPLETE");
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  }
}

main().catch((err) => {
  console.error("\nFATAL TEST FAILURE:", err);
  process.exit(1);
});
