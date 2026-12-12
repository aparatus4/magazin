import { getTranslations } from "next-intl/server";
import type { CommissionEventDto } from "@forma/contracts/commission";
import { commissionStatusKey } from "@/lib/commissions/policy";

/**
 * The commission's event trail, oldest first.
 *
 * Only the fields the Store API already limits itself to are shown: the public
 * message, the two statuses, who moved it and when. A private staff note never
 * reaches this DTO, so it cannot leak onto the customer's page by accident.
 */

export interface CommissionTimelineProps {
  events: CommissionEventDto[];
  locale: string;
}

const ACTOR_KEYS: Record<CommissionEventDto["actor_type"], string> = {
  customer: "actorCustomer",
  user: "actorStudio",
  system: "actorSystem",
  worker: "actorSystem",
};

export async function CommissionTimeline({ events, locale }: CommissionTimelineProps) {
  const t = await getTranslations({ locale, namespace: "Commissions" });
  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  /**
   * Two rule sources, in order: a known non-transition event gets its own label
   * ("price:set" is a quote, not a status change that moved the commission), then
   * a real status change gets the status copy, and anything else stays neutral.
   * Without the first rule the price event renders as a second "quote sent".
   */
  const titleFor = (event: CommissionEventDto): string => {
    if (event.event_type === "price:set") return t("timelinePriceSet");
    if (event.to_status && event.from_status !== event.to_status) {
      const key = commissionStatusKey(event.to_status);
      if (t.has(key)) return t(key);
    }
    if (event.to_status && event.from_status === null) {
      const key = commissionStatusKey(event.to_status);
      if (t.has(key)) return t(key);
    }
    return t("timelineUpdate");
  };

  if (events.length === 0) {
    return (
      <div className="empty-band">
        <h3>{t("timelineEmptyTitle")}</h3>
        <p>{t("timelineEmptyCopy")}</p>
      </div>
    );
  }

  return (
    <ol className="commission-timeline">
      {events.map((event) => {
        return (
          <li key={event.id} className="commission-timeline__item">
            <span className="commission-timeline__dot" aria-hidden="true" />
            <div className="commission-timeline__body">
              <p className="commission-timeline__title">{titleFor(event)}</p>
              {event.public_message ? (
                <p className="commission-timeline__message">{event.public_message}</p>
              ) : null}
              <p className="commission-timeline__meta">
                <time dateTime={event.created_at}>
                  {dateFormat.format(new Date(event.created_at))}
                </time>
                {" · "}
                {t(ACTOR_KEYS[event.actor_type])}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
