import { ISupplierAdapter } from "./supplier.adapter.interface.js";
import { EjoinEimsAdapter } from "./ejoin-eims.adapter.js";
import { BulkSmsBdAdapter } from "./bulksmsbd.adapter.js";
import { GenericHttpAdapter } from "./generic-http.adapter.js";
import { NestSmsAdapter } from "./nestsms.adapter.js";
import { QuickConnectAdapter } from "./quickconnect.adapter.js";
import { SmppClientAdapter } from "./smpp-client.adapter.js";

const ejoinAdapter = new EjoinEimsAdapter();
const bulkSmsBdAdapter = new BulkSmsBdAdapter();
const nestSmsAdapter = new NestSmsAdapter();
const quickConnectAdapter = new QuickConnectAdapter();
const smppClientAdapter = new SmppClientAdapter();
const genericAdapter = new GenericHttpAdapter();

export function getSupplierAdapter(supplierCodeOrType?: string | null, metadata?: any): ISupplierAdapter {
  const code = (supplierCodeOrType || "").toLowerCase();
  const adapterType = metadata?.adapterType ? String(metadata.adapterType).toLowerCase() : "";
  const protocol = metadata?.protocol ? String(metadata.protocol).toUpperCase() : "";

  if (adapterType === "smpp" || protocol === "SMPP" || code.includes("smpp") || code.includes("mindtree")) {
    return smppClientAdapter;
  }

  if (code.includes("nestsms") || code.includes("nest") || adapterType === "nestsms") {
    return nestSmsAdapter;
  }

  if (code.includes("quickconnect") || code.includes("quick") || adapterType === "quickconnect") {
    return quickConnectAdapter;
  }

  if (code.includes("ejoin") || code.includes("eims") || adapterType === "ejoin-eims") {
    return ejoinAdapter;
  }

  if (code.includes("bulksms") || code.includes("bd") || adapterType === "bulksmsbd") {
    return bulkSmsBdAdapter;
  }

  return genericAdapter;
}

export function isBulkSmsBdSupplier(
  supplierCodeOrType?: string | null,
  metadata?: any,
  supplierName?: string | null
): boolean {
  const code = (supplierCodeOrType || "").toLowerCase();
  const name = (supplierName || "").toLowerCase();
  const adapterType = metadata?.adapterType ? String(metadata.adapterType).toLowerCase() : "";
  return code.includes("bulksms") || name.includes("bulksmsbd") || adapterType === "bulksmsbd";
}
