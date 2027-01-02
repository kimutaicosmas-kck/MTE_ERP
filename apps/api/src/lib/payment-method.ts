export function isMpesaPaymentMethod(method: string) {
  return method === "MPESA" || method === "MPESA_PAYBILL" || method === "MPESA_TILL";
}

export function requiresMpesaReference(method: string) {
  return isMpesaPaymentMethod(method);
}