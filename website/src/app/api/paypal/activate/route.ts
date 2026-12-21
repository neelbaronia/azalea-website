import { paypalAction } from "@/lib/paypal-actions";

export function POST(request: Request) {
  return paypalAction(request, "activate");
}
