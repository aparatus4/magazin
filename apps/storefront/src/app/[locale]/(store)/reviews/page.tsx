import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/page-metadata";
import Image from "next/image";
import { ArrowUpRight, BadgeCheck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { GoogleReviewsBand } from "@/components/reviews/google-reviews-band";
import { RatingStars } from "@/components/reviews/rating-stars";
import { Link } from "@/i18n/navigation";
import {
  getOverallRating,
  listPublishedReviews,
} from "@/lib/medusa/queries/reviews";
import { getGoogleReviews } from "@/lib/reviews/google-reviews";

/**
 * `/reviews` — verified reviews only (§4.5, §9.8 item 6).
 *
 * Three honesty rules decide this page:
 *
 * 1. **Nothing is invented.** The page reads published reviews from the Store
 *    API; when there are none it says so and shows no stars, no average and no
 *    count. No seeded testimonial reaches this path.
 * 2. **Every review is verified by construction.** The API only returns rows
 *    written against a delivered order, so the badge describes the wiring rather
 *    than being a claim the page makes about itself.
 * 3. **Attribution is a first name or nothing.** The API sends `null` when the
 *    customer has no first name, and the page says "Verified customer" in the
 *    visitor's language instead of inventing a name.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "ReviewsPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    ...pageMetadata({ locale, path: "/reviews" }),
  };
}

const STARS = [5, 4, 3, 2, 1] as const;

export default async function ReviewsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations("ReviewsPage");
  const [summary, { reviews }, googleReviews] = await Promise.all([
    getOverallRating(),
    listPublishedReviews({ limit: 24 }),
    getGoogleReviews(locale),
  ]);

  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-GB", {
    year: "numeric",
    month: "long",
  });

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("intro")}
      />

      <section className="section section--flush">
        <div className="container">
          {summary.count === 0 ? (
            <div className="empty-band">
              <h2>{t("emptyTitle")}</h2>
              <p>{t("emptyCopy")}</p>
              <Link className="link-arrow" href="/shop">
                {t("cta")}
                <ArrowUpRight size={13} strokeWidth={1.7} />
              </Link>
            </div>
          ) : (
            <>
              <div className="proof-band" style={{ marginBottom: 32 }}>
                <p className="section-label">{t("averageLabel")}</p>
                <p className="review-summary">
                  <strong className="review-summary__average">
                    {summary.average?.toFixed(1)}
                  </strong>
                  <RatingStars
                    rating={summary.average}
                    count={summary.count}
                    label={t("starsLabel", { rating: summary.average ?? 0 })}
                    size={18}
                  />
                  <span>{t("countLabel", { count: summary.count })}</span>
                </p>

                <div className="rating-distribution" aria-label={t("distributionLabel")}>
                  {STARS.map((star) => {
                    const value = summary.distribution[String(star) as "1"];
                    const share =
                      summary.count > 0 ? Math.round((value / summary.count) * 100) : 0;

                    return (
                      <div className="rating-distribution__row" key={star}>
                        <span className="rating-distribution__label">{star}</span>
                        <span className="rating-distribution__track">
                          <span
                            className="rating-distribution__fill"
                            style={{ width: `${share}%` }}
                          />
                        </span>
                        <span className="rating-distribution__count">{value}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="card-grid card-grid--three">
                {reviews.map((review) => (
                  <article className="info-card" key={review.id}>
                    <div className="review-card__meta">
                      <RatingStars
                        rating={review.rating}
                        count={1}
                        label={t("starsLabel", { rating: review.rating })}
                      />
                      <span className="review-card__badge">
                        <BadgeCheck size={14} strokeWidth={1.7} aria-hidden="true" />
                        {t("verifiedLabel")}
                      </span>
                    </div>

                    {review.title ? <h2>{review.title}</h2> : null}
                    <p>{review.body}</p>

                    {review.photos.length > 0 ? (
                      <ul className="review-card__photos">
                        {review.photos.map((photo) => (
                          <li key={photo.id}>
                            {/*
                             * The stored object is already a bounded JPEG, so the
                             * optimizer has little to do; width/height are the
                             * real dimensions, which is what keeps the card from
                             * jumping while the image loads.
                             */}
                            <a
                              href={photo.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <Image
                                src={photo.url}
                                alt={t("photoAlt")}
                                width={photo.width}
                                height={photo.height}
                                sizes="(max-width: 720px) 40vw, 220px"
                              />
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    <p className="review-card__author">
                      {review.author ?? t("anonymousAuthor")}
                      {review.published_at
                        ? ` · ${dateFormat.format(new Date(review.published_at))}`
                        : ""}
                    </p>

                    {review.subject === "commission" ? (
                      /*
                       * A commission review is about a service and has no
                       * product to link. It says so, rather than rendering
                       * nothing: "verified" has to be legible about *what* was
                       * bought, and a portrait is not a catalogue item.
                       */
                      <p className="review-card__subject">{t("commissionSubject")}</p>
                    ) : review.product_handle ? (
                      <Link
                        className="link-arrow"
                        href={`/products/${review.product_handle}`}
                      >
                        {t("productLink")}
                        <ArrowUpRight size={13} strokeWidth={1.7} />
                      </Link>
                    ) : null}
                  </article>
                ))}
              </div>
            </>
          )}

          <GoogleReviewsBand data={googleReviews} />

          {/*
           * The write path lives in the account: a review needs a delivered
           * line item, and a form here would have to ask the customer for an
           * order id they never see.
           */}
          <div className="proof-band" style={{ marginTop: 32 }}>
            <p className="section-label">{t("writeLabel")}</p>
            <p className="section-copy">{t("writeCopy")}</p>
            <Link className="link-arrow" href="/account/orders">
              {t("writeCta")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
