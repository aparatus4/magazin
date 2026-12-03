import "server-only";
import { getChatDestinations } from "@/lib/env";

export type PurchaseChatChannel = "whatsapp" | "messenger";

export interface PurchaseChatLink {
  channel: PurchaseChatChannel;
  href: string;
}

export function getPurchaseChatLinks({
  locale,
  handle,
  title,
}: {
  locale: string;
  handle: string;
  title: string;
}): PurchaseChatLink[] {
  const links: PurchaseChatLink[] = [];
  // The env boundary already normalised and rejected malformed or placeholder
  // destinations; an invalid value simply hides the button.
  const { whatsappPhone: phone, messengerPage } = getChatDestinations();
  const productPath = `/${encodeURIComponent(locale)}/products/${encodeURIComponent(handle)}`;

  if (phone) {
    const message =
      locale === "ro"
        ? `Bună! Aș vrea să discut despre ${title} (${productPath}).`
        : `Hello! I would like to discuss ${title} (${productPath}).`;

    links.push({
      channel: "whatsapp",
      href: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    });
  }

  if (messengerPage) {
    links.push({
      channel: "messenger",
      href: `https://m.me/${encodeURIComponent(messengerPage)}`,
    });
  }

  return links;
}
