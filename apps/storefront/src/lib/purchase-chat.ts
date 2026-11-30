import "server-only";

export type PurchaseChatChannel = "whatsapp" | "messenger";

export interface PurchaseChatLink {
  channel: PurchaseChatChannel;
  href: string;
}

function readWhatsAppPhone(value: string | undefined): string | null {
  const digits = value?.replace(/\D/g, "") ?? "";

  // E.164 permits a maximum of 15 digits and cannot start with zero.
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

function readMessengerPage(value: string | undefined): string | null {
  const page = value?.trim() ?? "";

  // A page username is deliberately narrower than a URL: the destination is
  // always m.me, never an arbitrary environment-supplied origin.
  return /^[A-Za-z0-9.]{5,80}$/.test(page) ? page : null;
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
  const phone = readWhatsAppPhone(process.env.WHATSAPP_BUSINESS_PHONE);
  const messengerPage = readMessengerPage(process.env.MESSENGER_PAGE_USERNAME);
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
