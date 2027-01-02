export const CUSTOMER_PAYMENT_METHODS = [
  { value: "CASH", label: "Cash" },
  { value: "BANK", label: "Bank transfer" },
  { value: "MPESA_PAYBILL", label: "M-Pesa Paybill" },
  { value: "MPESA_TILL", label: "M-Pesa Till" },
  { value: "CHEQUE", label: "Cheque" },
] as const;

export function isMpesaPaymentMethod(method: string) {
  return method === "MPESA" || method === "MPESA_PAYBILL" || method === "MPESA_TILL";
}