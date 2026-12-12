import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { RatingStars } from "@/components/reviews/rating-stars";
import type { GoogleReviewsData } from "@forma/contracts/google-reviews";

/**
 * The attributed Google band on `/reviews` (§9.8 item 2614).
 *
 * It sits **apart** from the verified reviews on purpose: its own label, its own
 * heading, its own cards, its own link back to the profile. Nothing here reaches
 * the page's average, its distribution, a product's star band or any structured
 * data — those describe reviews we collected ourselves, and mixing two
 * populations would make every one of those numbers a half-truth.
 *
 * It renders nothing at all when Google is unconfigured or the answer was
 * unusable, which is today's state: the place belongs to the studio.
 */
export async function GoogleReviewsBand({ data }: { data: GoogleReviewsData | null }) {
  if (!data) return null;

  const t = await getTranslations("ReviewsPage");
  const heading = data.placeName ?? t("googleTitle");

  return (
    <section
      className="proof-band"
      aria-labelledby="google-reviews-title"
      style={{ marginTop: 40 }}
    >
      <p className="section-label">{t("googleLabel")}</p>
      <h2 id="google-reviews-title">{heading}</h2>
      <p className="section-copy">{t("googleIntro")}</p>

      {data.overallRating !== null && data.totalCount !== null && data.totalCount > 0 ? (
        <p className="review-summary">
          <strong className="review-summary__average">{data.overallRating.toFixed(1)}</strong>
          <RatingStars
            rating={data.overallRating}
            count={data.totalCount}
            label={t("starsLabel", { rating: data.overallRating })}
            size={18}
          />
          <span>{t("googleCount", { count: data.totalCount })}</span>
        </p>
      ) : null}

      <div className="card-grid card-grid--three">
        {data.reviews.map((review, index) => (
          <article className="info-card" key={`${review.author}-${index}`}>
            <div className="review-card__meta">
              <RatingStars
                rating={review.rating}
                count={1}
                label={t("starsLabel", { rating: review.rating })}
              />
              <span className="review-card__badge">{t("googleBadge")}</span>
            </div>

            {review.text.split(/\n{2,}/).map((paragraph, position) => (
              <p key={position}>{paragraph}</p>
            ))}

            <p className="review-card__author">
              {review.authorUrl ? (
                <a href={review.authorUrl} target="_blank" rel="noopener noreferrer nofollow">
                  {review.author}
                </a>
              ) : (
                review.author
              )}
              {review.relativeTime ? ` · ${review.relativeTime}` : ""}
            </p>
          </article>
        ))}
      </div>

      <a
        className="link-arrow"
        href={data.mapsUrl}
        target="_blank"
        rel="noopener noreferrer nofollow"
      >
        {t("googleCta")}
        <ArrowUpRight size={13} strokeWidth={1.7} />
      </a>
    </section>
  );
}
