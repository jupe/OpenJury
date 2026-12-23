"use client";

import EmptyState from "@/components/EmptyState";
import Image from "next/image";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthBoundary";
import { useRealtimeUpdates } from "@/lib/useRealtimeUpdates";
import { failureMessage } from "@/lib/errors";
import { noteInstallTrigger } from "@/lib/install-timing";
import TopicBanner from "@/components/TopicBanner";
import { useNow } from "@/components/CompetitionCard";
import { relativeTime } from "@/lib/relativeTime";
import { placeMessage } from "@/lib/placing";
import ThemeSelect from "@/components/ThemeSelect";
import { topicOf, type Topic } from "@/lib/topics";
import Breadcrumbs, { type Crumb } from "@/components/Breadcrumbs";
import Button, { ButtonLink } from "@/components/Button";
import Card from "@/components/Card";
import Podium, { PlaceRosette, type PodiumPlace } from "@/components/Podium";
import Rosette from "@/components/Rosette";
import IconButton, { Icon, IconLink, type IconName } from "@/components/IconButton";
import ImageLightbox from "@/components/ImageLightbox";
import CompetitionReminders from "@/components/CompetitionReminders";
import Toast, { type ToastMessage } from "@/components/Toast";
import { StatusBadge, nextTransition, previousTransition } from "@/components/CompetitionStatus";
import { accountLabel } from "@/lib/usernames";
import { CompetitionRole, competitionRoleHelp, type CompetitionRoleName } from "@/components/Membership";
import { useContextLocale, useLocale } from "@/lib/i18n";
import { useEffectiveGroupRole, useMemberView } from "@/components/PlatformAdmin";
import { TabList, TabPanel } from "@/components/Tabs";
import { availableAdminTabs, resolveAdminTab, type AdminTab } from "@/lib/admin-tabs";

type LocalizedError = { message: string; error?: string };

function localizedFailure(message: string, failure: unknown): LocalizedError {
  return {
    message,
    error: failure && typeof failure === "object" && "message" in failure && typeof failure.message === "string"
      ? failure.message : undefined,
  };
}

function ErrorText({ error }: { error: string | LocalizedError }) {
  const { t } = useLocale();
  return <>{typeof error === "string" ? t(error) : t(error.message, { error: t(error.error ?? "Please try again.") })}</>;
}

const formatPoints = (score: number, locale: string) => new Intl.NumberFormat(
  locale === "fi" ? "fi-FI" : "en",
  { maximumFractionDigits: 4 },
).format(score);

const MAX_MEDIA_FILES = 5;
const MAX_MEDIA_SIZE = 10 * 1024 * 1024;
const NO_PENDING_FILES: File[] = [];
const MEDIA_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/heic", "heic"],
  ["image/heif", "heif"],
]);
const EXTENSION_TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif",
};

/**
 * The file's image type. Some Android pickers and camera apps hand over
 * photos with no type (or a generic one), so the file name decides then.
 */
function mediaType(file: File) {
  if (MEDIA_TYPES.has(file.type)) return file.type;
  if (file.type && file.type !== "application/octet-stream") return file.type;
  return EXTENSION_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? file.type;
}

/**
 * A photo over the size limit, scaled down to fit when the browser can decode
 * it (phone cameras save 50 MB+ shots). Anything else is returned unchanged
 * and checked by the caller.
 */
async function fitImage(file: File): Promise<File> {
  if (file.size <= MAX_MEDIA_SIZE || !MEDIA_TYPES.has(mediaType(file)) || !("createImageBitmap" in window)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    for (const longest of [4096, 3072, 2048]) {
      const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
      if (blob && blob.size <= MAX_MEDIA_SIZE) {
        bitmap.close();
        return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
      }
    }
    bitmap.close();
  } catch {
    // HEIC and the like do not decode in most browsers: the size check explains.
  }
  return file;
}

type Competition = {
  id: string;
  name: string;
  description: string | null;
  rules: string | null;
  max_submission_images?: number;
  submission_type?: "photo" | "text";
  allow_participant_voting: boolean;
  status: string;
  topic?: string | null;
  submission_deadline: string | null;
  voting_deadline: string | null;
  results_publish_at: string | null;
  // A many-to-one embed is one object; untyped clients infer an array.
  groups?: { name: string; default_locale?: string } | { name: string; default_locale?: string }[] | null;
  // Row-level security returns only the signed-in member's own role.
  competition_participants?: { role: CompetitionRoleName }[] | null;
};

/** The competition's group language, for people who have not chosen their own. */
const groupLocaleOf = (competition: Competition) => [competition.groups].flat()[0]?.default_locale ?? null;

function competitionCrumbs(competitionId: string, competition: Competition, groupId: string | null, t: ReturnType<typeof useLocale>["t"]): Crumb[] {
  return [
    { label: t("Groups"), href: "/dashboard" },
    ...(groupId ? [{ label: [competition.groups].flat()[0]?.name || t("Group"), href: `/group/${encodeURIComponent(groupId)}` }] : []),
    { label: competition.name, href: `/competition/${encodeURIComponent(competitionId)}` },
  ];
}

function Deadlines({ competition }: { competition: Competition }) {
  const { t, formatDateTime } = useLocale();
  return (
    <>
      {competition.submission_deadline && (
        <p>{t("Submissions close {date}", { date: formatDateTime(competition.submission_deadline) })}</p>
      )}
      {competition.voting_deadline && (
        <p>{t("Voting closes {date}", { date: formatDateTime(competition.voting_deadline) })}</p>
      )}
    </>
  );
}

/** The details as the admin's settings tab shows them, all open. */
function CompetitionDetails({ competition, categories }: { competition: Competition; categories: Category[] }) {
  const { t } = useLocale();
  return (
    <>
      {competition.description && (
        <section>
          <h3 className="font-semibold">{t("Description")}</h3>
          <p className="whitespace-pre-wrap break-words">{competition.description}</p>
        </section>
      )}
      {competition.rules && (
        <section>
          <h3 className="font-semibold">{t("Rules")}</h3>
          <p className="whitespace-pre-wrap break-words">{competition.rules}</p>
        </section>
      )}
      {categories.length > 0 && (
        <section>
          <h3 className="font-semibold">{t("Scoring categories")}</h3>
          <ul className="list-inside list-disc">
            {categories.map((category) => (
              <li key={category.id}>
                {category.name} <span className="text-sm text-slate-600">({category.max_score} {t(category.max_score === 1 ? "point" : "points")})</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * Every deadline with its exact time, as members look it up: the page's
 * header shows only the current phase's time left. A phase an admin closed
 * early says so without its stale date.
 */
function Schedule({ competition }: { competition: Competition }) {
  const { t, formatDateTime } = useLocale();
  const now = useNow();
  const line = (at: string | null, closed: boolean, upcoming: string, passed: string, closedEarly: string) => {
    if (!at) return null;
    const ahead = Date.parse(at) > now;
    if (closed && ahead) return t(closedEarly);
    return t(ahead ? upcoming : passed, { date: formatDateTime(at) });
  };
  const items = [
    line(competition.submission_deadline, !["draft", "submission"].includes(competition.status), "Submissions close {date}", "Submissions closed {date}", "Submissions closed"),
    line(competition.voting_deadline, ["review_pending", "results_published"].includes(competition.status), "Voting closes {date}", "Voting closed {date}", "Voting closed"),
    // In review the page's next step already says when results come out.
    competition.results_publish_at && !["review_pending", "results_published"].includes(competition.status)
      ? t("Results are scheduled to be published {date}.", { date: formatDateTime(competition.results_publish_at) })
      : null,
  ].filter((item): item is string => !!item);
  if (!items.length) return null;
  return (
    <section>
      <h3 className="font-semibold text-slate-900">{t("Schedule")}</h3>
      <ul className="space-y-1">{items.map((item) => <li key={item}>{item}</li>)}</ul>
    </section>
  );
}

/**
 * The competition's reference text behind one disclosure button, so the page
 * opens on the competition and the member's own part in it. Closed by default.
 */
function CompetitionInfo({ competition, categories, roleHelp, open, onToggle, buttonRef }: {
  competition: Competition;
  categories: Category[];
  roleHelp: { summary: string; fixedReason: string | null } | null;
  open: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useLocale();
  const panelId = useId();
  return (
    <div className="competition-info border-t border-slate-100 pt-1">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex min-h-11 w-full scroll-mt-24 cursor-pointer items-center gap-2 rounded-lg py-2 text-left font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
      >
        <Icon name="info" className="size-5 shrink-0 text-indigo-700" />
        <span className="flex-1">{t("Instructions and details")}</span>
        <Icon name="chevronRight" className={`size-5 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
      </button>
      <div id={panelId} hidden={!open} className="mt-2 space-y-4 pb-1">
        <CompetitionDetails competition={competition} categories={categories} />
        <Schedule competition={competition} />
        {roleHelp && (
          <section>
            <h3 className="font-semibold text-slate-900">{t("Your role")}</h3>
            <p>{t(roleHelp.summary)}</p>
            {roleHelp.fixedReason && <p className="mt-1 text-sm text-slate-500">{t(roleHelp.fixedReason)}</p>}
          </section>
        )}
      </div>
    </div>
  );
}

function SubmissionText({ text }: { text?: string | null }) {
  return text ? (
    <p className="rounded-lg bg-slate-50 p-4 whitespace-pre-wrap break-words">{text}</p>
  ) : null;
}

type Submission = { id: string; title: string; media_keys: string[]; submission_text?: string | null };
type BlindEntry = { entry_number: number; media_keys: string[]; submission_text?: string | null };
type AdminEntry = { id: string; creator_id: string; title: string; media_keys: string[]; submission_text?: string | null };
type CompetitionAttendee = {
  user_id: string;
  display_name: string;
  role: string;
  has_submission: boolean;
  has_voted: boolean;
};
type ParticipationProgress = {
  joined_count: number;
  participant_count: number;
  submitted_count: number;
  complete_ballot_count: number;
  eligible_voter_count: number;
};
type Category = { id: string; name: string; max_score: number };
type SavedScore = { entry_number: number; category_id: string; score: number };
type PublishedResult = {
  rank: number;
  score: number | null;
  /** Null for members: only group admins learn how many ballots an entry got. */
  vote_count: number | null;
  title: string;
  creator_id: string;
  creator_name: string;
  is_disqualified: boolean;
  media_keys?: string[] | null;
  submission_text?: string | null;
};
type PublishedCategoryResult = {
  category_id: string;
  category_name: string;
  rank: number;
  score: number;
  title: string;
  creator_name: string;
};
type AdminReviewResult = {
  entry_id: string;
  creator_id: string;
  title: string;
  is_disqualified: boolean;
  rank: number | null;
  score: number | null;
  vote_count: number;
  disqualification_reason: string | null;
  disqualified_by: string | null;
  disqualified_at: string | null;
  disqualification_display: "exclude" | "bottom" | "remove_content";
  content_removed: boolean;
};
type AdminCategoryResult = {
  category_id: string;
  category_name: string;
  entry_id: string;
  title: string;
  creator_id: string;
  rank: number;
  score: number;
};

function localDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

/**
 * The winning entry's first photo as the cover of published results, with a
 * small winner badge. Members can already open this image in the results list.
 */
function WinnerCover({ client, mediaKey, title }: {
  client: ReturnType<typeof useAuth>["client"];
  mediaKey: string;
  title: string;
}) {
  const { t } = useLocale();
  const [url, setUrl] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    void client.storage.from("competition-submissions").download(mediaKey).then(({ data, error }) => {
      if (!active || error || !data) return;
      objectUrl = URL.createObjectURL(data);
      setUrl(objectUrl);
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, mediaKey]);
  // Without the image there is no cover; the results below still name the winner.
  if (!url) return null;
  return (
    <figure className="winner-cover relative mb-4 overflow-hidden rounded-xl">
      {/* eslint-disable-next-line @next/next/no-img-element -- a private blob URL, not an optimizable asset */}
      <img src={url} alt={t("Winning photo: {title}", { title })} className="h-44 w-full object-cover sm:h-64" />
      <figcaption className="winner-cover-badge absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full py-1 pr-3 pl-1 text-sm font-semibold">
        <Rosette petal="var(--color-golden)" tail="var(--color-rosette)" className="h-8 w-6 shrink-0" />
        <span className="truncate">{t("Winner:")} {title}</span>
      </figcaption>
    </figure>
  );
}

function MediaGallery({
  client,
  mediaKeys,
  label,
  removeLabel,
  onRemove,
  pendingFiles = NO_PENDING_FILES,
  onRemovePending,
  featured = false,
  thumb = false,
}: {
  client: ReturnType<typeof useAuth>["client"];
  mediaKeys: string[];
  label: string;
  /** With onRemove, each image gets a remove button with this accessible name. */
  removeLabel?: (key: string) => string;
  onRemove?: (key: string) => void;
  pendingFiles?: File[];
  onRemovePending?: (index: number) => void;
  /** For judging: the first photo spans the full width; the rest follow as thumbnails. */
  featured?: boolean;
  /**
   * One small square of the first photo, with a count of the rest; it opens
   * them all. "decorative" when the same photos are listed nearby.
   */
  thumb?: boolean | "decorative";
}) {
  const { t } = useLocale();
  const [images, setImages] = useState<Array<{ key: string; url: string }>>([]);
  const [pendingImages, setPendingImages] = useState<Array<{ key: string; url: string; fileIndex: number }>>([]);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const [openAt, setOpenAt] = useState<number | null>(null);
  const gallery = useRef<HTMLDivElement>(null);
  const keyList = (thumb === "decorative" ? mediaKeys.slice(0, 1) : mediaKeys).join("\n");

  useEffect(() => {
    const element = gallery.current;
    if (!element) return;
    if (!("IntersectionObserver" in window)) {
      void Promise.resolve().then(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "200px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const urls: string[] = [];
    void (async () => {
      try {
        await Promise.resolve();
        if (!active) return;
        setError("");
        setImages([]);
        for (const key of keyList ? keyList.split("\n") : []) {
          const { data, error: downloadError } = await client.storage
            .from("competition-submissions")
            .download(key);
          if (!active) return;
          if (downloadError) throw downloadError;
          const url = URL.createObjectURL(data);
          urls.push(url);
          setImages((current) => [...current, { key, url }]);
        }
      } catch {
        if (active) setError("Some private media could not be loaded.");
      }
    })();
    return () => {
      active = false;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [client, keyList, visible]);

  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    void Promise.resolve().then(() => {
      if (!active) return;
      setPendingImages(pendingFiles.map((file, fileIndex) => {
        const url = URL.createObjectURL(file);
        urls.push(url);
        return {
          key: `pending:${fileIndex}:${file.name}`,
          url,
          fileIndex,
        };
      }));
    });
    return () => {
      active = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [pendingFiles]);

  const shown: Array<{ key: string; url: string; fileIndex?: number }> = [
    ...images.filter(({ key }) => mediaKeys.includes(key)),
    ...pendingImages,
  ];
  const [lead, ...rest] = featured ? shown : [];
  if (thumb) {
    return (
      <div ref={gallery} className="relative size-14 shrink-0 overflow-hidden rounded-lg bg-slate-100">
        {shown[0] && thumb === "decorative" && (
          <Image src={shown[0].url} alt="" width={112} height={112} unoptimized className="size-full object-cover" />
        )}
        {shown[0] && thumb !== "decorative" && (
          <button type="button" title={t("Open gallery")} onClick={() => setOpenAt(0)} className="block size-full cursor-zoom-in">
            <Image src={shown[0].url} alt={`${label} 1`} width={112} height={112} unoptimized className="size-full object-cover" />
          </button>
        )}
        {mediaKeys.length > 1 && (
          <span aria-hidden className="pointer-events-none absolute right-0.5 bottom-0.5 rounded-full bg-slate-900/75 px-1.5 text-xs font-semibold text-white">+{mediaKeys.length - 1}</span>
        )}
        {error && <span role="alert" className="sr-only">{t(error)}</span>}
        {openAt !== null && shown.length > 0 && (
          <ImageLightbox images={shown} label={label} start={Math.min(openAt, shown.length - 1)} onClose={() => setOpenAt(null)} />
        )}
      </div>
    );
  }
  return (
    <div ref={gallery} className={featured && mediaKeys.length ? "space-y-2" : mediaKeys.length || pendingFiles.length ? "min-h-24 sm:min-h-28" : ""}>
      {error && mediaKeys.length > 0 && <p role="alert">{t(error)}</p>}
      {featured && mediaKeys.length > 0 && (
        // The space is held while the photo loads, so the ballot below doesn't jump.
        <div className="featured-photo aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-100">
          {lead && (
            <button
              type="button"
              title={t("Open gallery")}
              onClick={() => setOpenAt(0)}
              className="block size-full cursor-zoom-in"
            >
              <Image
                src={lead.url}
                alt={`${label} 1`}
                width={1200}
                height={900}
                unoptimized
                className="size-full object-contain"
              />
            </button>
          )}
        </div>
      )}
      {featured && mediaKeys.length > 1 && (
        // Held before any download finishes: thumbnail, its 1 px border each side, and pb-1.
        // No scrollbar, which would add its own height once many photos overflow;
        // the row still scrolls by swipe, wheel and keyboard focus.
        <ul className="flex min-h-[4.375rem] snap-x gap-2 overflow-x-auto pb-1 [scrollbar-width:none] sm:min-h-[5.375rem] [&::-webkit-scrollbar]:hidden">
          {rest.map((image, index) => (
            <li key={image.key} className="shrink-0 snap-start">
              <button
                type="button"
                title={t("Open gallery")}
                onClick={() => setOpenAt(index + 1)}
                className="block cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 hover:border-indigo-400"
              >
                <Image src={image.url} alt={`${label} ${index + 2}`} width={160} height={160} unoptimized className="h-16 w-16 object-cover sm:h-20 sm:w-20" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!featured && shown.length > 0 && (
        <ul className="flex snap-x gap-2 overflow-x-auto pb-1">
          {shown.map((image, index) => (
            <li key={image.key} className="relative shrink-0 snap-start">
              <button
                type="button"
                title={t("Open gallery")}
                onClick={() => setOpenAt(index)}
                className="block cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 hover:border-indigo-400"
              >
                <Image
                  src={image.url}
                  alt={`${label} ${index + 1}`}
                  width={224}
                  height={224}
                  unoptimized
                  className="h-24 w-24 object-cover sm:h-28 sm:w-28"
                />
              </button>
              {onRemove && (removeLabel || onRemovePending) && (
                <button
                  type="button"
                  aria-label={image.fileIndex !== undefined
                    ? t("Remove image {number}", { number: mediaKeys.length + image.fileIndex + 1 })
                    : removeLabel?.(image.key)}
                  title={image.fileIndex !== undefined
                    ? t("Remove image {number}", { number: mediaKeys.length + image.fileIndex + 1 })
                    : removeLabel?.(image.key)}
                  onClick={() => image.fileIndex !== undefined
                    ? onRemovePending?.(image.fileIndex)
                    : onRemove(image.key)}
                  className="absolute top-0 right-0 flex size-11 cursor-pointer items-start justify-end p-1"
                >
                  <span className="flex size-6 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-red-700">
                    <Icon name="cancel" className="size-4" />
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {openAt !== null && shown.length > 0 && (
        <ImageLightbox images={shown} label={label} start={Math.min(openAt, shown.length - 1)} onClose={() => setOpenAt(null)} />
      )}
    </div>
  );
}

/**
 * The current phase's deadline as time left: "Voting closes in 5 days", with
 * the exact time beside it from 640 px up. Once it has passed it leaves the
 * header; the schedule under "Instructions and details" keeps every deadline
 * with its exact time. Updates every minute.
 */
function Deadline({ at, upcoming }: { at: string; upcoming: string }) {
  const { t, locale, formatDateTime } = useLocale();
  const now = useNow();
  const until = Date.parse(at) - now;
  if (until <= 0) return null;
  const exact = formatDateTime(at);
  return (
    <p className="flex min-w-0 items-center gap-1">
      <Icon name="clock" className="size-4 shrink-0 text-slate-500" />
      <time dateTime={at} title={exact}>
        <span className="font-semibold text-slate-900">{t(upcoming, { when: relativeTime(locale, until) })}</span>
        <span className="hidden text-slate-500 sm:inline"> · {exact}</span>
      </time>
    </p>
  );
}

type NextStep = { heading?: string; message: string; values?: Record<string, string | number>; href?: string; action?: string };

/**
 * The one thing this member can do next on a competition, shown under its
 * title so it needs no scrolling; the deadlines are right above it. Null when
 * the page below already says it.
 */
function memberNextStep({ status, role, submissionOpen, votingOpen, canVote, hasEntry, voted, total }: {
  status: string;
  role: CompetitionRoleName | null;
  submissionOpen: boolean;
  votingOpen: boolean;
  canVote: boolean;
  hasEntry: boolean;
  voted: number;
  total: number;
}): NextStep | null {
  if (status === "submission") {
    // Joining stays open for the whole submission phase, even after its deadline.
    if (!role) return { message: "Choose how you take part to join.", href: "#take-part", action: "Take part" };
    if (!submissionOpen) return { message: "Entries are closed. Voting starts soon." };
    if (role === "audience") return { message: "You vote once entries close. Entries stay anonymous while you vote." };
    if (!hasEntry) return { message: "Your entry is still missing.", href: "#your-entry", action: "Submit your entry" };
    // The entry itself, with its edit button, shows above the step.
    return null;
  }
  if (status === "voting" && !votingOpen) {
    return { heading: "Voting closed", message: "The voting deadline has passed. Preliminary results are not available to members." };
  }
  if (status === "voting") {
    if (!role) return { message: "Join as audience to vote on the entries.", href: "#take-part", action: "Take part" };
    if (!canVote) return { heading: "Voting in progress", message: "The audience is voting on anonymous entries now. Participants do not vote." };
    if (total === 0) return null;
    if (voted < total) {
      return {
        message: total === 1 ? "{voted} of {total} entry voted." : "{voted} of {total} entries voted.",
        values: { voted, total },
        href: "#ballot",
        action: voted ? "Continue voting" : "Start voting",
      };
    }
    return { message: "You have voted on every entry. You can change scores until voting closes." };
  }
  if (status === "review_pending") {
    return { heading: "Voting ended", message: "Voting has ended! The administrator is reviewing the results. Please wait for the results to be published." };
  }
  if (status === "results_published") return { message: "The results are out.", href: "#results", action: "See results" };
  return null;
}

/**
 * For group admins only: how many have submitted or voted and how many are
 * still awaited, linking to the admin overview. The counts come from the
 * admin-only participation RPC, so members never receive them.
 */
function AdminProgressLink({ competitionId, status, progress }: { competitionId: string; status: string; progress: ParticipationProgress }) {
  const { t } = useLocale();
  const voting = status === "voting";
  const done = voting ? progress.complete_ballot_count : progress.submitted_count;
  const total = voting ? progress.eligible_voter_count : progress.participant_count;
  const waiting = Math.max(total - done, 0);
  const label = t(voting ? "Voted {done}/{total} · waiting {waiting}" : "Submitted {done}/{total} · waiting {waiting}", { done, total, waiting });
  return (
    <Link
      href={`/competition/${encodeURIComponent(competitionId)}/admin?tab=overview`}
      data-testid="admin-progress"
      title={t("Open the competition overview")}
      className="admin-progress flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-900 hover:border-indigo-400 hover:bg-indigo-50"
    >
      <Icon name={voting ? "ballot" : "images"} className="size-5 shrink-0 text-indigo-700" />
      <span className="min-w-0 flex-1">{label}</span>
      <span aria-hidden className="hidden h-1.5 w-16 shrink-0 sm:block overflow-hidden rounded-full bg-slate-100">
        <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} />
      </span>
      <Icon name="chevronRight" className="size-4 shrink-0 text-slate-500" />
    </Link>
  );
}

/** Two ballots for one entry match when every category has the same score; key order is ignored. */
function sameScores(a: Record<string, string>, b: Record<string, string>) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => (a[key] ?? "0") === (b[key] ?? "0"));
}

export function EntryWorkspace({ competitionId }: { competitionId: string }) {
  const { t, formatDateTime, locale } = useLocale();
  const { client, session } = useAuth();
  const [competition, setCompetition] = useState<Competition | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  // Kept while the competition reloads, so the page does not switch languages back and forth.
  const [groupLocale, setGroupLocale] = useState<string | null>(null);
  useContextLocale(groupLocale);
  // The real role is kept; member view hides admin tools without reloading.
  const [groupRole, setGroupRole] = useState<string | null>(null);
  const isAdmin = useEffectiveGroupRole(groupRole) === "admin";
  const [role, setRole] = useState<CompetitionRoleName | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [blindEntries, setBlindEntries] = useState<BlindEntry[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [ballotScores, setBallotScores] = useState<Record<number, Record<string, string>>>({});
  // Scores as last saved on the server; an entry listed here has been voted on.
  const [savedBallots, setSavedBallots] = useState<Record<number, Record<string, string>>>({});
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  // Slider moves are saved after a short pause; saves for one entry run in order.
  const pendingBallots = useRef(new Map<number, { timer: number; save: () => void }>());
  // The entry whose first complete ballot, once saved, moves on to the next
  // unscored entry; and the latest scores, which that move checks again.
  const advanceFrom = useRef<number | null>(null);
  const latestScores = useRef<Record<number, Record<string, string>>>({});
  const mounted = useRef(true);
  const ballotQueue = useRef(new Map<number, Promise<void>>());
  const [publishedResults, setPublishedResults] = useState<PublishedResult[]>([]);
  const [publishedCategoryResults, setPublishedCategoryResults] = useState<PublishedCategoryResult[]>([]);
  const [submissionOpen, setSubmissionOpen] = useState(false);
  const [votingOpen, setVotingOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [submissionText, setSubmissionText] = useState("");
  const [newFiles, setNewFiles] = useState<File[]>([]);
  // The saved values the form last started from for this competition, moved
  // on by this tab's own saves. A realtime reload, such as after an admin edits
  // the details, keeps fields the member has changed since.
  const loaded = useRef<{
    id: string;
    title: string;
    text: string;
    // Ballot drafts are kept only while the same ballot stays open.
    ballotEntries: string | null;
    ballots: Record<number, Record<string, string>>;
  } | null>(null);
  const [removedKeys, setRemovedKeys] = useState<string[]>([]);
  const [cleanupKeys, setCleanupKeys] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | LocalizedError>("");
  const [saveMessage, setSaveMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  // A sent entry shows as a summary; Edit swaps it for the form until the
  // member saves or cancels, so the old entry and the form never show together.
  // Keyed by competition, so moving to another competition starts closed.
  const [editingId, setEditingId] = useState<string | null>(null);
  // Photos still being prepared (resized) after a pick; saving waits for them.
  const [preparing, setPreparing] = useState(0);
  const selection = useRef(0);
  const editing = editingId === competitionId;
  const setEditing = (open: boolean) => setEditingId(open ? competitionId : null);
  const editButton = useRef<HTMLButtonElement>(null);
  // Instructions and details start closed; "Read the instructions" opens them.
  const [infoOpen, setInfoOpen] = useState(false);
  const infoButton = useRef<HTMLButtonElement>(null);
  // Admins see how many have submitted or voted, from the admin-only RPC.
  const [adminProgress, setAdminProgress] = useState<ParticipationProgress | null>(null);

  const load = useCallback(async () => {
    const previous = loaded.current?.id === competitionId ? loaded.current : null;
    setError("");
    // A refresh (back from the camera or photo picker, realtime, reconnect)
    // keeps the page in place: tearing it down would scroll to the top and
    // remove the file inputs while the picker may still be handing over a photo.
    if (!previous) {
      setLoading(true);
      setCompetition(null);
      setGroupRole(null);
      setSubmission(null);
      setBlindEntries([]);
      setCategories([]);
      setBallotScores({});
      setSavedBallots({});
      setPublishedResults([]);
      setPublishedCategoryResults([]);
    }
    try {
      const result = await client.from("competitions")
        .select("id,group_id,name,description,rules,max_submission_images,submission_type,allow_participant_voting,status,topic,submission_deadline,voting_deadline,results_publish_at,groups(name,default_locale),competition_participants(role)")
        .eq("id", competitionId)
        .maybeSingle();
      if (result.error || !result.data) {
        setGroupId(null);
        // Deleted, or access revoked: what is on screen is no longer theirs to see.
        // (A failed request keeps the page, with the error above it.)
        if (!result.error) {
          loaded.current = null;
          setCompetition(null);
          setSubmission(null);
          setBlindEntries([]);
          setPublishedResults([]);
          setPublishedCategoryResults([]);
          setEditingId(null);
        }
        setError(result.error
          ? localizedFailure("Unable to load competition: {error}", result.error)
          : { message: "Competition not found or access denied." });
        return;
      }
      setGroupId(result.data.group_id);
      setGroupLocale(groupLocaleOf(result.data));
      setCompetition(result.data);
      setSubmissionOpen(result.data.status === "submission"
        && (!result.data.submission_deadline
          || Date.parse(result.data.submission_deadline) > Date.now()));
      const isVotingOpen = result.data.status === "voting"
        && (!result.data.voting_deadline
          || Date.parse(result.data.voting_deadline) > Date.now());
      setVotingOpen(isVotingOpen);
      const myRole = result.data.competition_participants?.[0]?.role ?? null;
      setRole(myRole);
      const isBallotOpen = isVotingOpen && (myRole === "audience"
        || (myRole === "participant" && result.data.allow_participant_voting));
      const [membership, mine, blind, categoryResult, savedBallot, finalResults, finalCategories] = await Promise.all([
        client.from("group_members").select("role")
          .eq("group_id", result.data.group_id).eq("user_id", session.user.id).maybeSingle(),
        client.rpc("get_my_submission", { p_competition_id: competitionId }),
        isBallotOpen
          ? client.rpc("get_blind_voting_entries", { p_competition_id: competitionId })
          : Promise.resolve({ data: [], error: null }),
        client.from("categories").select("id,name,max_score")
          .eq("competition_id", competitionId).order("name"),
        isBallotOpen
          ? client.rpc("get_my_ballot", { p_competition_id: competitionId })
          : Promise.resolve({ data: [], error: null }),
        result.data.status === "results_published"
          ? client.rpc("get_published_competition_results", { p_competition_id: competitionId })
          : Promise.resolve({ data: [], error: null }),
        result.data.status === "results_published"
          ? client.rpc("get_published_competition_category_results", { p_competition_id: competitionId })
          : Promise.resolve({ data: [], error: null }),
      ]);
      // Only decides whether to offer the admin page; the server enforces access.
      setGroupRole(membership.data?.role ?? null);
      if (mine.error) {
        setError(localizedFailure("Unable to load your submission: {error}", mine.error));
        return;
      }
      const own = (mine.data || [])[0] as Submission | undefined;
      setSubmission(own || null);
      const ownTitle = own?.title || "";
      const ownText = own?.submission_text || "";
      setTitle((current) => previous && current !== previous.title ? current : ownTitle);
      setSubmissionText((current) => previous && current !== previous.text ? current : ownText);
      if (blind.error) {
        setError(localizedFailure("Unable to load anonymous entries: {error}", blind.error));
        return;
      }
      if (categoryResult.error) {
        setError(localizedFailure("Unable to load scoring categories: {error}", categoryResult.error));
        return;
      }
      if (savedBallot.error) {
        setError(localizedFailure("Unable to load your ballot: {error}", savedBallot.error));
        return;
      }
      if (finalResults.error) {
        setError(localizedFailure("Unable to load published results: {error}", finalResults.error));
        return;
      }
      if (finalCategories.error) {
        setError(localizedFailure("Unable to load published category winners: {error}", finalCategories.error));
        return;
      }
      setBlindEntries((blind.data || []) as BlindEntry[]);
      setCategories((categoryResult.data || []) as Category[]);
      setPublishedResults((finalResults.data || []) as PublishedResult[]);
      setPublishedCategoryResults((finalCategories.data || []) as PublishedCategoryResult[]);
      const saved = (savedBallot.data || []).reduce(
        (scores: Record<number, Record<string, string>>, score: SavedScore) => ({
          ...scores,
          [score.entry_number]: {
            ...scores[score.entry_number],
            [score.category_id]: String(score.score),
          },
        }),
        {},
      );
      // Entry numbers are reassigned when voting restarts, so a draft only
      // carries over while the ballot stays open on the same entries.
      const ballotEntries = isBallotOpen
        ? ((blind.data || []) as BlindEntry[]).map((entry) => entry.entry_number).sort((a, b) => a - b).join(",")
        : null;
      const sameBallot = ballotEntries !== null && previous?.ballotEntries === ballotEntries;
      setBallotScores((current) => {
        if (!sameBallot) return saved;
        const merged = { ...saved };
        for (const [entry, scores] of Object.entries(current)) {
          if (!sameScores(scores, previous.ballots[Number(entry)] ?? {})) merged[Number(entry)] = scores;
        }
        return merged;
      });
      setSavedBallots(saved);
      loaded.current = { id: competitionId, title: ownTitle, text: ownText, ballotEntries, ballots: saved };
    } catch {
      setError({ message: "Unable to load competition submissions. Please try again." });
    } finally {
      setLoading(false);
    }
  }, [client, competitionId, session.user.id]);

  useRealtimeUpdates(client, session.user.id, groupId, load);

  // Each load (realtime included) replaces the competition, so the counts follow it.
  const progressPhase = competition && ["submission", "voting"].includes(competition.status) ? competition : null;
  useEffect(() => {
    if (!progressPhase || !isAdmin) {
      void Promise.resolve().then(() => setAdminProgress(null));
      return;
    }
    let active = true;
    void Promise.resolve(client.rpc("get_admin_competition_participation_progress", { p_competition_id: progressPhase.id }))
      .then(({ data, error: progressError }) => {
        if (active) setAdminProgress(progressError ? null : ((data || []) as ParticipationProgress[])[0] ?? null);
      }, () => undefined);
    return () => { active = false; };
  }, [client, progressPhase, isAdmin]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load, session.user.id]);

  useEffect(() => {
    if (competition?.status !== "results_published") return;
    let active = true;
    void (async () => {
      const [results, categoryResults] = await Promise.all([
        client.rpc("get_published_competition_results", { p_competition_id: competitionId }),
        client.rpc("get_published_competition_category_results", { p_competition_id: competitionId }),
      ]);
      if (!active || results.error || categoryResults.error) return;
      setPublishedResults((results.data || []) as PublishedResult[]);
      setPublishedCategoryResults((categoryResults.data || []) as PublishedCategoryResult[]);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [client, competitionId, competition?.status, session.user.user_metadata.display_name]);

  useEffect(() => {
    const deadline = competition?.status === "submission"
      ? competition.submission_deadline
      : competition?.status === "voting" ? competition.voting_deadline : null;
    if (!deadline) return;
    const delay = Date.parse(deadline) - Date.now();
    if (delay <= 0) return;
    const timer = window.setTimeout(() => void load(), delay + 1);
    return () => window.clearTimeout(timer);
  }, [competition, load]);

  const editable = competition?.status === "submission" && submissionOpen && role === "participant";
  // A first entry needs the form straight away; a sent one opens it with Edit.
  const showForm = editable && (!submission || editing);

  function startEditing() {
    setSaveMessage("");
    setEditing(true);
    requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>("#your-entry h2");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
      document.getElementById("your-entry")?.scrollIntoView({ block: "start" });
    });
  }

  function cancelEditing() {
    selection.current++;
    setPreparing(0);
    setTitle(loaded.current?.title ?? submission?.title ?? "");
    setSubmissionText(loaded.current?.text ?? submission?.submission_text ?? "");
    setNewFiles([]);
    setRemovedKeys([]);
    setError("");
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }
  const canVote = role === "audience" || (role === "participant" && competition?.allow_participant_voting);
  const activeMedia = (submission?.media_keys || []).filter((key) => !removedKeys.includes(key));
  const maxSubmissionImages = competition?.max_submission_images ?? MAX_MEDIA_FILES;

  async function selectFiles(files: FileList | null, append = false) {
    const picked = Array.from(files || []);
    if (!picked.length) return;
    // Large photos are resized first. Cancel bumps the generation, so a
    // result that lands after it is dropped rather than refilling the draft.
    const generation = selection.current;
    setPreparing((count) => count + 1);
    let selected: File[];
    try {
      selected = await Promise.all(picked.map(fitImage));
    } finally {
      // A cancelled pick was already uncounted by Cancel.
      if (generation === selection.current) setPreparing((count) => Math.max(0, count - 1));
    }
    if (generation !== selection.current) return;
    const existing = append ? newFiles : [];
    const available = maxSubmissionImages - activeMedia.length - existing.length;
    if (selected.length > available) {
      setError(t("An entry may contain up to {count} images.", { count: maxSubmissionImages }));
      if (!append) setNewFiles([]);
      return;
    }
    if (selected.some((file) => !MEDIA_TYPES.has(mediaType(file)) || file.size < 1 || file.size > MAX_MEDIA_SIZE)) {
      setError(t("Choose JPEG, PNG, WebP, HEIC, or HEIF images no larger than 10 MB each."));
      if (!append) setNewFiles([]);
      return;
    }
    setError("");
    setSaveMessage("");
    setNewFiles((current) => append ? [...current, ...selected] : selected);
  }

  async function cleanup(keys: string[]) {
    if (!keys.length) return [];
    const { error: cleanupError } = await client.storage
      .from("competition-submissions")
      .remove(keys);
    return cleanupError ? keys : [];
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || preparing || !competition || !editable) return;
    if (competition.submission_type !== "text" && activeMedia.length + newFiles.length === 0) {
      setError(t("Add at least one photo: a photo entry cannot be saved without one."));
      setSaveMessage("");
      return;
    }
    // A first save creates the entry; keep its form open until the save succeeds.
    setEditing(true);
    setSaving(true);
    setError("");
    setSaveMessage("");
    let entryId = submission?.id || null;
    const uploaded: string[] = [];
    // The fields as sent; edits typed during the request stay unsaved.
    const sent = { title, text: submissionText };
    const acknowledge = () => {
      if (loaded.current?.id === competitionId) loaded.current = { ...loaded.current, ...sent };
    };
    try {
      if (competition.submission_type === "text") {
        const { data: savedEntryId, error: saveTextError } = await client.rpc("save_text_submission", {
          p_competition_id: competitionId,
          p_entry_id: entryId,
          p_title: title.trim(),
          p_submission_text: submissionText.trim(),
        });
        if (saveTextError || !savedEntryId) throw saveTextError || new Error(t("Unable to save submission."));
        setSubmission({
          id: savedEntryId,
          title: title.trim(),
          media_keys: [],
          submission_text: submissionText.trim(),
        });
        acknowledge();
        setEditing(false);
        setSaveMessage(t("Thanks for taking part! Your entry has been saved."));
        return;
      }

      const initialKeys = submission?.media_keys || [];
      // Uploads need an entry id: a first entry is created before them. An
      // existing entry changes only in the final save, so a failed upload
      // leaves it exactly as it was (and Cancel's restored values true).
      let savedEntryId = entryId;
      if (!savedEntryId) {
        const { data: initialId, error: initialError } = await client.rpc("save_submission", {
          p_competition_id: competitionId,
          p_entry_id: null,
          p_title: title.trim(),
          p_media_keys: initialKeys,
        });
        if (initialError || !initialId) throw initialError || new Error(t("Unable to save submission."));
        savedEntryId = initialId as string;
        entryId = savedEntryId;
      }

      for (const file of newFiles) {
        const type = mediaType(file);
        const extension = MEDIA_TYPES.get(type);
        if (!extension) throw new Error(t("Choose a supported image type."));
        const key = `${competitionId}/${savedEntryId}/${crypto.randomUUID()}.${extension}`;
        const { error: uploadError } = await client.storage
          .from("competition-submissions")
          // Storage reads the type from the file itself (sent as a form part),
          // so a file that came without one gets it set here.
          .upload(key, file.type === type ? file : new File([file], file.name, { type }), {
            cacheControl: "0",
            contentType: type,
            upsert: false,
          });
        if (uploadError) throw uploadError;
        uploaded.push(key);
      }

      const desiredKeys = [...activeMedia, ...uploaded];
      const { error: saveError } = await client.rpc("save_submission", {
        p_competition_id: competitionId,
        p_entry_id: savedEntryId,
        p_title: title.trim(),
        p_media_keys: desiredKeys,
      });
      if (saveError) throw saveError;

      setSubmission({ id: savedEntryId, title: title.trim(), media_keys: desiredKeys, submission_text: null });
      acknowledge();
      setRemovedKeys([]);
      setNewFiles([]);
      setEditing(false);
      if (fileInput.current) fileInput.current.value = "";
      const pendingCleanup = await cleanup([
        ...initialKeys.filter((key) => !desiredKeys.includes(key)),
        ...cleanupKeys,
      ]);
      setCleanupKeys(pendingCleanup);
      setError(pendingCleanup.length ? t("Saved, but some removed media could not be cleaned up. Retry cleanup below.") : "");
      setSaveMessage(t("Thanks for taking part! Your entry has been saved."));
    } catch (saveError) {
      const pendingCleanup = await cleanup(uploaded);
      setCleanupKeys(pendingCleanup);
      setError(localizedFailure("Unable to save submission: {error}", saveError));
      if (!submission && (entryId || competition.submission_type === "text")) {
        const { data } = await client.rpc("get_my_submission", { p_competition_id: competitionId });
        const own = (data || [])[0] as Submission | undefined;
        if (own) setSubmission(own);
      }
    } finally {
      setSaving(false);
    }
  }

  async function retryCleanup() {
    const pending = await cleanup(cleanupKeys);
    setCleanupKeys(pending);
    if (pending.length) setError(t("Some media could not be cleaned up. Please retry."));
    else setError("");
  }

  useEffect(() => { latestScores.current = ballotScores; }, [ballotScores]);

  // The sticky voting progress sits just below the site header, whose height
  // changes with the screen width and while the connection banner shows.
  const ballotShown = competition?.status === "voting" && votingOpen && !!canVote;
  useEffect(() => {
    const header = document.querySelector<HTMLElement>(".site-header");
    if (!ballotShown || !header) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--site-header-height", `${header.getBoundingClientRect().height}px`));
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--site-header-height");
    };
  }, [ballotShown]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A voter who moves on while the vote saves keeps their place: focusing or
  // pressing anything outside the entry cancels its pending move.
  useEffect(() => {
    if (!ballotShown) return;
    const leave = (event: Event) => {
      const from = advanceFrom.current;
      if (from === null) return;
      const source = document.getElementById(`entry-${from}`);
      if (!source || !(event.target instanceof Node) || !source.contains(event.target)) advanceFrom.current = null;
    };
    document.addEventListener("focusin", leave);
    document.addEventListener("pointerdown", leave);
    return () => {
      document.removeEventListener("focusin", leave);
      document.removeEventListener("pointerdown", leave);
    };
  }, [ballotShown]);

  /** Heights of the sticky header and progress bar, plus a small gap. */
  function coveredHeight() {
    return (document.querySelector(".site-header")?.getBoundingClientRect().height ?? 0)
      + (document.querySelector("[data-testid=ballot-progress]")?.getBoundingClientRect().height ?? 0) + 16;
  }

  /** The entry is still part of what the voter sees, below the sticky bars. */
  function entryInView(entryNumber: number) {
    const source = document.getElementById(`entry-${entryNumber}`);
    if (!source) return false;
    const rect = source.getBoundingClientRect();
    return rect.bottom > coveredHeight() && rect.top < window.innerHeight;
  }

  /** Moves view and keyboard focus to the first unscored entry after this one. */
  function advanceAfter(entryNumber: number) {
    const unscored = (entry: number) => categories.some((category) => (latestScores.current[entry]?.[category.id] || "0") === "0");
    const from = blindEntries.findIndex((item) => item.entry_number === entryNumber);
    const next = blindEntries.slice(from + 1).find((entry) => unscored(entry.entry_number));
    const heading = next && document.getElementById(`entry-${next.entry_number}-heading`);
    if (!heading) return;
    // Clear of the sticky header and progress bar at their current heights.
    const covered = coveredHeight();
    heading.focus({ preventScroll: true });
    window.scrollTo({
      top: (heading.closest("li") ?? heading).getBoundingClientRect().top + window.scrollY - covered,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }

  // Leaving the page saves any score change still waiting for its pause.
  useEffect(() => {
    const pending = pendingBallots.current;
    return () => {
      for (const { timer, save } of [...pending.values()]) {
        window.clearTimeout(timer);
        save();
      }
    };
  }, []);

  /** An unscored category uses zero as a client-side placeholder; saved scores start at one. */
  function ballotScore(entryNumber: number, category: Category) {
    return ballotScores[entryNumber]?.[category.id] || "0";
  }

  /** The entry's displayed scores are the ones saved on the server. */
  function isRecorded(entryNumber: number) {
    return categories.every((category) =>
      savedBallots[entryNumber]?.[category.id] === ballotScore(entryNumber, category));
  }

  function saveBallot(entryNumber: number, scores: Record<string, string>) {
    const previous = ballotQueue.current.get(entryNumber) ?? Promise.resolve();
    const next = previous.then(async () => {
      try {
        const { error: ballotError } = await client.rpc("save_ballot", {
          p_competition_id: competitionId,
          p_entry_number: entryNumber,
          p_scores: categories.map((category) => ({
            category_id: category.id,
            score: Number(scores[category.id]),
          })),
        });
        if (ballotError) throw ballotError;
        setSavedBallots((current) => ({ ...current, [entryNumber]: scores }));
        noteInstallTrigger("voted");
        if (loaded.current?.id === competitionId) {
          loaded.current = { ...loaded.current, ballots: { ...loaded.current.ballots, [entryNumber]: scores } };
        }
        setToast({ id: Date.now(), text: t("Vote recorded · Entry {number}", { number: entryNumber }), tone: "success" });
        // Only a saved vote moves on, only while the screen still shows it,
        // and only while the voter is still at that entry.
        if (mounted.current && advanceFrom.current === entryNumber && sameScores(latestScores.current[entryNumber] ?? {}, scores)) {
          advanceFrom.current = null;
          if (entryInView(entryNumber)) advanceAfter(entryNumber);
        }
      } catch {
        setToast({ id: Date.now(), text: t("Couldn't save your vote for Entry {number}. Select a score to try again.", { number: entryNumber }), tone: "error" });
      }
    });
    ballotQueue.current.set(entryNumber, next);
  }

  function changeScore(entryNumber: number, categoryId: string, value: string) {
    if (!votingOpen) return;
    const scores = {
      ...Object.fromEntries(categories.map((category) => [category.id, ballotScore(entryNumber, category)])),
      [categoryId]: value,
    };
    const wasIncomplete = categories.some((category) => ballotScore(entryNumber, category) === "0");
    setBallotScores((current) => ({ ...current, [entryNumber]: scores }));
    // Completing an entry's ballot moves on to the next unscored entry once
    // the vote is saved. Editing another entry or emptying this one cancels it.
    const complete = !Object.values(scores).some((score) => Number(score) < 1);
    if (wasIncomplete && complete) advanceFrom.current = entryNumber;
    else if (advanceFrom.current !== entryNumber || !complete) advanceFrom.current = null;
    const pending = pendingBallots.current;
    window.clearTimeout(pending.get(entryNumber)?.timer);
    pending.delete(entryNumber);
    if (Object.values(scores).some((score) => Number(score) < 1)) return;
    const save = () => {
      pending.delete(entryNumber);
      saveBallot(entryNumber, scores);
    };
    pending.set(entryNumber, { timer: window.setTimeout(save, 400), save });
  }

  // Ties share a rank, so the podium is the first three placed entries in rank order.
  const podium = publishedResults
    .filter((result) => !result.is_disqualified && result.rank >= 1 && result.rank <= 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 3);
  // The member's own best placed entry, as the first thing in the results.
  const ranked = publishedResults.filter((result) => !result.is_disqualified);
  const mine = ranked.filter((result) => result.creator_id === session.user.id).sort((a, b) => a.rank - b.rank)[0];
  const myPlace = mine ? { rank: mine.rank, title: mine.title, ...placeMessage(mine.rank, locale) } : null;
  // The cover shows the first winner that has a photo; text entries have none.
  const winnerCover = podium.find((result) => result.rank === 1 && (result.media_keys?.length ?? 0) > 0);

  const pageHeading = <h1 className="text-3xl font-bold">{t("Competition")}</h1>;
  if (loading) return <>{pageHeading}<p role="status">{t("Loading competition…")}</p></>;
  if (!competition) return <>{pageHeading}<p role="alert"><ErrorText error={error || { message: "Competition is unavailable." }} /></p></>;

  // Entries this member can vote on, and how many already hold a recorded vote.
  // A vote counts once a complete ballot is saved, even while it is being revised.
  const votedCount = blindEntries.filter((entry) => {
    const saved = savedBallots[entry.entry_number];
    return !!saved && categories.every((category) => Number(saved[category.id] ?? 0) >= 1);
  }).length;
  const step = memberNextStep({
    status: competition.status,
    role,
    submissionOpen,
    votingOpen,
    canVote: !!canVote,
    hasEntry: !!submission,
    voted: votedCount,
    total: blindEntries.length,
  });
  const hasInfo = !!(competition.description || competition.rules || categories.length > 0
    || competition.submission_deadline || competition.voting_deadline || competition.results_publish_at
    || (role && ["draft", "submission", "voting"].includes(competition.status)));

  // The member's own entry, as the first thing they look for once it is in.
  const ownEntry = submission && role === "participant" && ["submission", "voting"].includes(competition.status) && !showForm && (
    <section aria-labelledby="own-entry-heading" className="own-entry flex items-center gap-3 rounded-xl border border-slate-200 p-2">
      {competition.submission_type === "text" ? (
        <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><Icon name="text" className="size-6" /></span>
      ) : (
        <MediaGallery thumb={editable ? "decorative" : true} client={client} mediaKeys={submission.media_keys} label={t("Your submission image")} />
      )}
      <div className="min-w-0 flex-1">
        <h3 id="own-entry-heading" className="text-xs font-semibold text-slate-500">{t("Your entry")}</h3>
        <p className="break-words font-semibold text-slate-900">{submission.title}</p>
        {competition.status === "voting" ? (
          <p className="text-sm">{t("You cannot vote on your own entry.")}</p>
        ) : (
          <>
            <p className="flex items-center gap-1 text-sm font-medium text-emerald-700"><Icon name="done" className="size-4" />{t("Sent")}</p>
            {editable && <p className="text-xs text-slate-500">{t("Editable until entries close.")}</p>}
          </>
        )}
        {competition.submission_type === "text" && submission.submission_text && (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-indigo-700 underline underline-offset-4">{t("Read your entry")}</summary>
            <SubmissionText text={submission.submission_text} />
          </details>
        )}
      </div>
      {editable && (
        <Button ref={editButton} variant="secondary" className="min-h-11 shrink-0 gap-1.5 px-3 py-2" onClick={startEditing}>
          <Icon name="edit" className="size-4" />{t("Edit")}
        </Button>
      )}
    </section>
  );
  const savedNotice = saveMessage && !showForm && (
    <p role="status" className="rounded-lg bg-emerald-50 p-3 font-medium text-emerald-800">{saveMessage}</p>
  );

  return (
    <div className="space-y-4 sm:space-y-6">
      <Breadcrumbs headedCurrent items={competitionCrumbs(competitionId, competition, groupId, t).map((crumb, index, all) =>
        index === all.length - 1 ? { label: crumb.label } : crumb)} />
      <Card
        title={competition.name}
        headingLevel={1}
        banner={<TopicBanner topic={competition.topic} className="topic-banner-slim" />}
        action={isAdmin ? <IconLink icon="gauge" label={<span className="sr-only sm:not-sr-only">{t("Manage")}</span>} href={`/competition/${encodeURIComponent(competitionId)}/admin`} aria-label={t("Manage competition")} /> : undefined}
      >
        {/* Which competition: its phase and the time left in it, on one line. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p><span className="sr-only">{t("Status:")} </span><StatusBadge status={competition.status} /></p>
          {competition.status === "submission" && competition.submission_deadline && (
            <Deadline at={competition.submission_deadline} upcoming="Submissions close {when}" />
          )}
          {competition.status === "voting" && competition.voting_deadline && (
            <Deadline at={competition.voting_deadline} upcoming="Voting closes {when}" />
          )}
        </div>
        {isAdmin && adminProgress && (
          <AdminProgressLink competitionId={competitionId} status={competition.status} progress={adminProgress} />
        )}
        {/* The member's own part comes before any reference text, however long. */}
        <section aria-labelledby="participation-heading" className="participation space-y-3">
          <h2 id="participation-heading" className="sr-only">{t("Your participation")}</h2>
          {/* While entries are open the entry is the member's part; while voting, the ballot comes first. */}
          {competition.status !== "voting" && <>{ownEntry}{savedNotice}</>}
          {competition.status === "results_published" && myPlace && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-3">
              <p className="my-result flex min-w-0 items-center gap-3 font-semibold text-slate-900" data-testid="my-result">
                {myPlace.rank <= 3 && <span aria-hidden="true"><PlaceRosette place={myPlace.rank as PodiumPlace} className="h-10 w-8" /></span>}
                <span className="min-w-0">
                  {t(myPlace.message, myPlace.values)}
                  <span className="block text-sm font-normal text-slate-600">{myPlace.title}</span>
                </span>
              </p>
              <ButtonLink href="#results" className="min-h-11 py-2">{t("See results")}</ButtonLink>
            </div>
          )}
          {step && !(myPlace && competition.status === "results_published") && (
            <div className="next-step" data-testid="next-step">
              <div className="min-w-0">
                {step.heading && <h3 className="font-semibold">{t(step.heading)}</h3>}
                <p className={step.heading ? "font-normal" : ""}>{t(step.message, step.values)}</p>
                {competition.status === "review_pending" && competition.results_publish_at && (
                  <p className="mt-1 font-normal">{t("Results are scheduled to be published {date}.", { date: formatDateTime(competition.results_publish_at) })}</p>
                )}
              </div>
              {step.href && step.action && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <ButtonLink href={step.href} className="min-h-11 py-2">{t(step.action)}</ButtonLink>
                  {/* Before a first entry, the rules are a tap away. */}
                  {step.href === "#your-entry" && hasInfo && (
                    <button type="button" className="min-h-11 cursor-pointer px-1 text-sm font-semibold text-indigo-700 underline underline-offset-4" onClick={() => {
                      setInfoOpen(true);
                      requestAnimationFrame(() => {
                        const button = infoButton.current;
                        if (!button) return;
                        const headerHeight = document.querySelector(".site-header")?.getBoundingClientRect().height ?? 0;
                        window.scrollTo({
                          top: window.scrollY + button.getBoundingClientRect().top - headerHeight - 16,
                          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
                        });
                        button.focus({ preventScroll: true });
                      });
                    }}>{t("Read the instructions")}</button>
                  )}
                </div>
              )}
            </div>
          )}
          {competition.status === "voting" && ownEntry}
          {role && ["draft", "submission", "voting"].includes(competition.status) && (
            <CompetitionRole
              inline
              competitionId={competitionId}
              status={competition.status}
              role={role}
              hasEntry={!!submission}
              allowParticipantVoting={competition.allow_participant_voting}
              onChanged={() => void load()}
            />
          )}
        </section>
        {hasInfo && (
          <CompetitionInfo
            competition={competition}
            categories={categories}
            roleHelp={role && ["draft", "submission", "voting"].includes(competition.status)
              ? competitionRoleHelp({ status: competition.status, role, hasEntry: !!submission, allowParticipantVoting: competition.allow_participant_voting })
              : null}
            open={infoOpen}
            onToggle={() => setInfoOpen((open) => !open)}
            buttonRef={infoButton}
          />
        )}
      </Card>

      {!role && ["draft", "submission", "voting"].includes(competition.status) && (
        <CompetitionRole
          competitionId={competitionId}
          status={competition.status}
          role={role}
          hasEntry={!!submission}
          allowParticipantVoting={competition.allow_participant_voting}
          onChanged={() => void load()}
        />
      )}

      {showForm && (
        <Card id="your-entry" title={t(submission ? "Edit your submission" : "Submit an entry")}>
          <form onSubmit={save} className="space-y-4" aria-busy={saving}>
            <label className="block">{t("Entry title")}
              <input
                required
                maxLength={100}
                value={title}
                onChange={(event) => {
                  setSaveMessage("");
                  setTitle(event.target.value);
                }}
                className="mt-1 block w-full rounded border border-slate-300 p-2"
              />
            </label>
            {competition.submission_type === "text" ? (
              <label className="block">{t("Your text entry")}
                <textarea
                  required
                  maxLength={10000}
                  rows={12}
                  value={submissionText}
                  onChange={(event) => {
                    setSaveMessage("");
                    setSubmissionText(event.target.value);
                  }}
                  className="mt-1 block w-full rounded border border-slate-300 p-3"
                />
                <span className="mt-1 block text-xs text-slate-500">{t("Up to 10000 characters.")}</span>
              </label>
            ) : (
              <>
                <MediaGallery
                  client={client}
                  mediaKeys={activeMedia}
                  label={t("Your submission image")}
                  removeLabel={(key) => t("Remove image {number}", { number: (submission?.media_keys.indexOf(key) ?? 0) + 1 })}
                  onRemove={(key) => {
                    setSaveMessage("");
                    setRemovedKeys((current) => [...current, key]);
                  }}
                  pendingFiles={newFiles}
                  onRemovePending={(index) => {
                    setSaveMessage("");
                    setNewFiles((current) => current.filter((_, fileIndex) => fileIndex !== index));
                  }}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="secondary" className="gap-2 px-3" onClick={() => captureInput.current?.click()}>
                    <Icon name="camera" className="size-5 shrink-0" />{t("Take a photo")}
                  </Button>
                  <Button variant="secondary" className="gap-2 px-3" onClick={() => fileInput.current?.click()}>
                    <Icon name="addImage" className="size-5 shrink-0" />{t("Choose from gallery")}
                  </Button>
                </div>
                <p className="text-xs text-slate-500">{t("JPEG, PNG, WebP, HEIC, or HEIF · up to {count} images, 10 MB each", { count: maxSubmissionImages })}</p>
                {/* image/* rather than a list of types: Android only opens its
                    photo picker (the gallery) for image/*. With a list it shows
                    a generic chooser of camera, camcorder and files instead.
                    The types are checked on selection. */}
                {/* One photo per pick: with multiple, the picker waits for a
                    separate Done tap that members miss. Pick again for more. */}
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/*"
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(event) => {
                    const { files } = event.currentTarget;
                    void selectFiles(files, true);
                    event.currentTarget.value = "";
                  }}
                  className="sr-only"
                />
                <input
                  ref={captureInput}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(event) => {
                    const { files } = event.currentTarget;
                    void selectFiles(files, true);
                    event.currentTarget.value = "";
                  }}
                  className="sr-only"
                />
                {activeMedia.length + newFiles.length === 0 && (
                  <p className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-800">
                    <Icon name="addImage" className="size-5 shrink-0" />{t("Add at least one photo to your entry.")}
                  </p>
                )}
                {newFiles.length > 0 && <p>{t(newFiles.length === 1 ? "1 new image selected." : "{count} new images selected.", { count: newFiles.length })}</p>}
                {removedKeys.length > 0 && <p role="status">{t("Save submission to delete the removed images.")}</p>}
              </>
            )}
            {saveMessage && <p role="status" className="rounded-lg bg-emerald-50 p-3 font-medium text-emerald-800">{saveMessage}</p>}
            {error && <p role="alert"><ErrorText error={error} /></p>}
            <div className="flex flex-wrap justify-end gap-2">
              {submission && (
                <Button variant="secondary" disabled={saving} onClick={cancelEditing}>{t("Cancel")}</Button>
              )}
              <Button type="submit" disabled={saving || preparing > 0} className="gap-2">
                <Icon name={saving || preparing ? "pending" : "save"} className="size-5" />
                {t(saving ? "Saving…" : preparing ? "Preparing photo…" : submission ? "Save submission" : "Submit entry")}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {cleanupKeys.length > 0 && (
        <Button disabled={saving} onClick={() => void retryCleanup()}>{t("Retry media cleanup")}</Button>
      )}

      {competition.status === "voting" && votingOpen && canVote && (
        <Card id="ballot" title={t("Anonymous entries")}>
          <p className="text-sm text-slate-600">
            {t("Changes save automatically once every category of this entry is scored.")}
          </p>
          {blindEntries.length > 0 && (
            <div className="ballot-progress" data-testid="ballot-progress">
              <p className="mb-1 text-sm font-semibold text-slate-900">
                {t(blindEntries.length === 1 ? "{voted} of {total} entry voted" : "{voted} of {total} entries voted", { voted: votedCount, total: blindEntries.length })}
              </p>
              <progress
                aria-label={t(blindEntries.length === 1 ? "{voted} of {total} entry voted" : "{voted} of {total} entries voted", { voted: votedCount, total: blindEntries.length })}
                max={blindEntries.length}
                value={votedCount}
                className="block w-full [--progress-fill:var(--color-emerald-600)]"
              />
            </div>
          )}
          {blindEntries.length ? (
            <ol className="space-y-6">
              {blindEntries.map((entry) => {
                const recorded = isRecorded(entry.entry_number);
                const incomplete = categories.some((category) => ballotScore(entry.entry_number, category) === "0");
                const helpId = `ballot-help-${entry.entry_number}`;
                return (
                  <li key={entry.entry_number} id={`entry-${entry.entry_number}`} className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 id={`entry-${entry.entry_number}-heading`} tabIndex={-1} className="font-semibold">{t("Entry {number}", { number: entry.entry_number })}</h2>
                      {/* One short state per entry; the ballot's instructions are above. */}
                      <span id={helpId} className={`rounded-full px-2 py-0.5 text-xs font-semibold ${recorded
                        ? "bg-emerald-100 text-emerald-800"
                        : incomplete ? "bg-slate-100 text-slate-700" : "bg-amber-100 text-amber-800"}`}>
                        {t(recorded ? "Voted" : incomplete ? "Not voted yet" : "Not saved yet")}
                      </span>
                    </div>
                    {competition.submission_type === "text" ? (
                      <SubmissionText text={entry.submission_text} />
                    ) : (
                      <MediaGallery
                        client={client}
                        featured
                        mediaKeys={entry.media_keys}
                        label={t("Anonymous entry {number} image", { number: entry.entry_number })}
                      />
                    )}
                    <div className="space-y-4">
                      {categories.map((category) => {
                        const id = `ballot-${entry.entry_number}-${category.id}`;
                        const score = Number(ballotScore(entry.entry_number, category));
                        const points = score === 0 ? t("Not scored") : t(category.max_score === 1 ? "{score} of {max} point" : "{score} of {max} points", { score, max: category.max_score });
                        const min = savedBallots[entry.entry_number] ? 1 : 0;
                        const ticks = Array.from({ length: 5 }, (_, index) =>
                          1 + Math.round((category.max_score - 1) * index / 4));
                        return (
                          <fieldset key={category.id} aria-describedby={helpId} className="min-w-0">
                            <legend className="mb-2 w-full">
                              <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                                <span id={`${id}-label`} className="break-words font-medium">{category.name}</span>
                                <span className="font-semibold tabular-nums text-indigo-700">{points}</span>
                              </span>
                            </legend>
                            {category.max_score <= 10 ? (
                              <div className="grid grid-cols-[repeat(auto-fit,minmax(2.75rem,1fr))] gap-2">
                                {Array.from({ length: category.max_score }, (_, index) => index + 1).map((value) => (
                                  <button
                                    key={value}
                                    type="button"
                                    aria-label={t(category.max_score === 1 ? "{score} of {max} point" : "{score} of {max} points", { score: value, max: category.max_score })}
                                    aria-pressed={score === value}
                                    onClick={() => changeScore(entry.entry_number, category.id, String(value))}
                                    className={`min-h-11 rounded-lg border font-semibold tabular-nums ${score === value
                                      ? "border-indigo-600 bg-indigo-600 text-white"
                                      : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50"}`}
                                  >
                                    {value}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <div className="flex items-start gap-3">
                                <button
                                  type="button"
                                  aria-label={t("Decrease points for {category}", { category: category.name })}
                                  disabled={score <= 1}
                                  onClick={() => changeScore(entry.entry_number, category.id, String(score - 1))}
                                  className="h-11 w-11 shrink-0 rounded-lg border border-slate-300 bg-white text-xl disabled:opacity-40"
                                >−</button>
                                <div className="min-w-0 flex-1">
                                  <input
                                    id={id}
                                    type="range"
                                    min={min}
                                    max={category.max_score}
                                    step={1}
                                    value={score}
                                    aria-labelledby={`${id}-label`}
                                    aria-describedby={helpId}
                                    aria-valuetext={points}
                                    onChange={(event) => changeScore(entry.entry_number, category.id, event.target.value)}
                                    className="vote-score-range w-full cursor-pointer"
                                    style={{ backgroundImage: `linear-gradient(to right, var(--color-golden) ${(score - min) / (category.max_score - min) * 100}%, var(--score-track) ${(score - min) / (category.max_score - min) * 100}%)` }}
                                  />
                                  <div aria-hidden className="relative mx-3 h-6 text-xs tabular-nums text-slate-600">
                                    {ticks.map((value) => (
                                      <span key={value} className="absolute -translate-x-1/2 border-t border-slate-300 pt-1" style={{ left: `${(value - min) / (category.max_score - min) * 100}%` }}>{value}</span>
                                    ))}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  aria-label={t("Increase points for {category}", { category: category.name })}
                                  disabled={score >= category.max_score}
                                  onClick={() => changeScore(entry.entry_number, category.id, String(score + 1))}
                                  className="h-11 w-11 shrink-0 rounded-lg border border-slate-300 bg-white text-xl disabled:opacity-40"
                                >+</button>
                              </div>
                            )}
                          </fieldset>
                        );
                      })}
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <EmptyState icon="frame" tint="photography"><p>{t("No entries are available for blind voting.")}</p></EmptyState>
          )}
          <Toast toast={toast} onDismiss={dismissToast} />
        </Card>
      )}
      {competition.status === "results_published" && (
        <Card id="results" title={t("Published results")}>
          {winnerCover?.media_keys?.[0] && (
            <WinnerCover client={client} mediaKey={winnerCover.media_keys[0]} title={winnerCover.title} />
          )}
          {podium.length > 0 && (
            <section className="mb-6">
              <h2 className="sr-only">{t("Top 3 winners")}</h2>
              <Podium label={t("Top 3 winners")} spots={podium.map((result) => ({
                key: `${result.rank}:${result.creator_id}`,
                place: result.rank as PodiumPlace,
                name: result.title,
                detail: <>
                  <span className="block">{accountLabel(result.creator_name) || t("Participant")}</span>
                  {result.score !== null && <span className="block">{formatPoints(result.score, locale)} {t(result.score === 1 ? "point" : "points")}</span>}
                </>,
              }))} />
            </section>
          )}
          {publishedResults.length ? (
            <ol className="space-y-3">
              {publishedResults.map((result) => (
                <li key={`${result.rank}:${result.creator_id}`} className={`space-y-2 rounded-xl border border-slate-200 p-4 ${result.rank === 1 && !result.is_disqualified ? "winner-result" : ""}`}>
                  <div className="flex items-start gap-3">
                    {!result.is_disqualified && result.rank >= 1 && result.rank <= 3 && (
                      <PlaceRosette place={result.rank as PodiumPlace} className="h-12 w-10" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <h2 className="font-semibold">{t("Rank {rank}: {title}", { rank: result.rank, title: result.title })}</h2>
                      <p>{t("Submitted by {name}", { name: accountLabel(result.creator_name) || t("Participant") })}</p>
                    </div>
                  </div>
                  {result.media_keys && result.media_keys.length > 0 && (
                    <MediaGallery client={client} mediaKeys={result.media_keys} label={`${result.title} image`} />
                  )}
                  <SubmissionText text={result.submission_text} />
                  {result.is_disqualified
                    ? <p>{t("Disqualified")}</p>
                    : <p><span className="result-score text-slate-900">{result.score === null ? "—" : `${formatPoints(result.score, locale)} ${t(result.score === 1 ? "point" : "points")}`}</span>
                      {/* How many voted is participation, which only admins follow. */}
                      {isAdmin && result.vote_count !== null && <> · {t(result.vote_count === 1 ? "1 complete ballot" : "{count} complete ballots", { count: result.vote_count })}</>}</p>}
                </li>
              ))}
            </ol>
          ) : <p>{t("No results were published.")}</p>}
          {publishedCategoryResults.length > 0 && (
            <section className="mt-6 space-y-3">
              <h2 className="text-lg font-semibold">{t("Category winners")}</h2>
              {[...new Map(publishedCategoryResults.map((result) => [
                result.category_id,
                result.category_name,
              ])).entries()].map(([categoryId, categoryName]) => (
                <section key={categoryId}>
                  <h3 className="font-semibold">{categoryName}</h3>
                  <ol className="list-inside list-decimal">
                    {publishedCategoryResults.filter((result) => result.category_id === categoryId).map((result, index) => (
                      <li key={`${categoryId}:${index}`} className={result.rank === 1 ? "category-winner font-semibold text-amber-800" : ""}>
                        {result.rank === 1 ? `${t("Winner:")} ` : ""}{result.title} ({accountLabel(result.creator_name)})
                        {" — "}{formatPoints(result.score, locale)} {t(result.score === 1 ? "point" : "points")}
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </section>
          )}
        </Card>
      )}
      {error && !showForm && <p role="alert"><ErrorText error={error} /></p>}
    </div>
  );
}

export function AdminSubmissions({ competitionId }: { competitionId: string }) {
  const { session } = useAuth();
  // Remount for each account so a switched user (e.g. a demo persona) never sees stale admin data.
  // The view reads ?tab= from the URL, which needs a Suspense boundary when prerendered.
  return <Suspense><AdminSubmissionsView key={session.user.id} competitionId={competitionId} /></Suspense>;
}

function AdminSubmissionsView({ competitionId }: { competitionId: string }) {
  const { t, formatDateTime, locale } = useLocale();
  const memberView = useMemberView();
  const { client, session } = useAuth();
  const [groupId, setGroupId] = useState<string | null>(null);
  // Kept while the competition reloads, so the page does not switch languages back and forth.
  const [groupLocale, setGroupLocale] = useState<string | null>(null);
  useContextLocale(groupLocale);
  const [attempt, setAttempt] = useState(0);
  const [entries, setEntries] = useState<AdminEntry[]>([]);
  const [attendees, setAttendees] = useState<CompetitionAttendee[]>([]);
  const [participationProgress, setParticipationProgress] = useState<ParticipationProgress | null>(null);
  const [competitionRoles, setCompetitionRoles] = useState<Record<string, CompetitionRoleName>>({});
  const [reviewResults, setReviewResults] = useState<AdminReviewResult[] | null>(null);
  const [reviewCategories, setReviewCategories] = useState<AdminCategoryResult[]>([]);
  const [competitionCategories, setCompetitionCategories] = useState<Category[]>([]);
  const [competitionStatus, setCompetitionStatus] = useState("");
  const [publishAt, setPublishAt] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [dispositions, setDispositions] = useState<Record<string, "exclude" | "bottom" | "remove_content">>({});
  const [pendingMediaCleanup, setPendingMediaCleanup] = useState<Record<string, string[]>>({});
  const [workingEntry, setWorkingEntry] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | LocalizedError>("");
  const [forbidden, setForbidden] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [competition, setCompetition] = useState<Competition | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [transitionError, setTransitionError] = useState<LocalizedError | null>(null);
  const [notifyMembers, setNotifyMembers] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState("");
  const [notificationsPending, setNotificationsPending] = useState(false);
  const [pushPending, setPushPending] = useState(false);
  const [sendingPush, setSendingPush] = useState(false);
  const [detailsDraft, setDetailsDraft] = useState<{ name: string; description: string; rules: string; maxSubmissionImages: number; topic: Topic; openedTopic: Topic } | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState<LocalizedError | null>(null);
  const [detailsMessage, setDetailsMessage] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<{
    submission: string;
    voting: string;
    // The fields as the form opened, and the stored times behind them.
    opened: { submission: string; voting: string };
    stored: { submission: string | null; voting: string | null };
  } | null>(null);
  const [savingDeadlines, setSavingDeadlines] = useState(false);
  const [deadlinesError, setDeadlinesError] = useState<LocalizedError | null>(null);
  const [deadlinesMessage, setDeadlinesMessage] = useState("");
  // The open tab lives in ?tab=, so links and reloads keep it; without one the status picks it.
  const searchParams = useSearchParams();
  const refresh = useCallback(() => {
    setLoading(true);
    setError("");
    setEntries([]);
    setAttendees([]);
    setParticipationProgress(null);
    setReviewResults(null);
    setCompetitionCategories([]);
    setCompetitionStatus("");
    setCompetition(null);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [submissionResult, competitionResult, attendeeResult, participationResult, roleResult, notificationResult, pushResult, categoryResult] = await Promise.all([
          client.rpc("get_admin_submissions", { p_competition_id: competitionId }),
          client.from("competitions")
            .select("id,group_id,name,description,rules,max_submission_images,submission_type,allow_participant_voting,status,topic,submission_deadline,voting_deadline,results_publish_at,groups(name,default_locale)")
            .eq("id", competitionId).maybeSingle(),
          client.rpc("get_admin_competition_attendees", { p_competition_id: competitionId }),
          client.rpc("get_admin_competition_participation_progress", { p_competition_id: competitionId }),
          client.rpc("get_competition_participants", { p_competition_id: competitionId }),
          client.rpc("get_my_pending_competition_start_emails", { p_competition_id: competitionId }),
          client.rpc("get_my_pending_competition_push", { p_competition_id: competitionId }),
          client.from("categories").select("id,name,max_score")
            .eq("competition_id", competitionId).order("name"),
        ]);
        if (!active) return;
        if (submissionResult.error?.code === "42501") {
          setForbidden(true);
          return;
        }
        if (submissionResult.error) {
          setError(localizedFailure("Unable to load admin submissions: {error}", submissionResult.error));
          return;
        }
        if (competitionResult.error || !competitionResult.data) {
          setError(competitionResult.error
            ? localizedFailure("Unable to load competition status: {error}", competitionResult.error)
            : { message: "Unable to load competition status: Competition not found." });
          return;
        }
        if (attendeeResult.error) {
          setError(localizedFailure("Unable to load competition attendees: {error}", attendeeResult.error));
          return;
        }
        if (participationResult.error) {
          setError(localizedFailure("Unable to load competition participation progress: {error}", participationResult.error));
          return;
        }
        if (categoryResult.error) {
          setError(localizedFailure("Unable to load scoring categories: {error}", categoryResult.error));
          return;
        }
        setGroupId(competitionResult.data.group_id);
        setGroupLocale(groupLocaleOf(competitionResult.data));
        setAttendees((attendeeResult.data || []) as CompetitionAttendee[]);
        setParticipationProgress(((participationResult.data || []) as ParticipationProgress[])[0] ?? {
          joined_count: 0,
          participant_count: 0,
          submitted_count: 0,
          complete_ballot_count: 0,
          eligible_voter_count: 0,
        });
        // Roles only annotate the attendee list, so a failure leaves them out.
        setCompetitionRoles(Object.fromEntries(((roleResult.data || []) as Array<{ user_id: string; role: CompetitionRoleName }>)
          .map((row) => [row.user_id, row.role])));
        setCompetition(competitionResult.data);
        setCompetitionCategories((categoryResult.data || []) as Category[]);
        setPublishAt(localDateTime(competitionResult.data.results_publish_at));
        setEntries((submissionResult.data || []) as AdminEntry[]);
        setCompetitionStatus(competitionResult.data.status);
        if (!pushResult.error) setPushPending(pushResult.data === true);
        if (!notificationResult.error) {
          setNotificationsPending(notificationResult.data === true);
          if (notificationResult.data === true) {
            setNotificationMessage("Submissions are open, but some emails could not be sent. Retry notifications.");
          }
        }
        if (competitionResult.data.status === "review_pending") {
          const [review, categories] = await Promise.all([
            client.rpc("get_admin_review_results", { p_competition_id: competitionId }),
            client.rpc("get_admin_review_category_results", { p_competition_id: competitionId }),
          ]);
          if (!active) return;
          if (review.error) setError(localizedFailure("Unable to load preliminary results: {error}", review.error));
          else setReviewResults((review.data || []) as AdminReviewResult[]);
          if (categories.error) setError(localizedFailure("Unable to load category winners: {error}", categories.error));
          else setReviewCategories((categories.data || []) as AdminCategoryResult[]);
        }
      } catch {
        if (active) setError({ message: "Unable to load admin submissions. Please try again." });
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [client, competitionId, attempt, session.user.user_metadata.display_name]);

  useRealtimeUpdates(client, session.user.id, groupId, refresh);

  async function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detailsDraft || savingDetails) return;
    setSavingDetails(true);
    setDetailsError(null);
    try {
      const { error: saveError } = await client.rpc("save_competition_details", {
        p_competition_id: competitionId,
        p_name: detailsDraft.name.trim(),
        p_description: detailsDraft.description.trim() || null,
        p_rules: detailsDraft.rules.trim() || null,
        p_max_submission_images: detailsDraft.maxSubmissionImages,
        // Null keeps the stored theme, so an unchanged pick cannot undo another admin's change.
        p_topic: detailsDraft.topic === detailsDraft.openedTopic ? null : detailsDraft.topic,
      });
      if (saveError) throw saveError;
      setDetailsDraft(null);
      setDetailsMessage("Competition details saved.");
      refresh();
    } catch (failure) {
      setDetailsError(localizedFailure("Unable to save competition details: {error}", failure));
    } finally {
      setSavingDetails(false);
    }
  }

  async function saveDeadlines(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scheduleDraft || savingDeadlines) return;
    // A field left as it opened keeps the exact stored time; the database checks the order.
    const resolve = (value: string, opened: string, stored: string | null) =>
      value === opened ? stored : value ? new Date(value).toISOString() : null;
    setSavingDeadlines(true);
    setDeadlinesError(null);
    try {
      const { error: saveError } = await client.rpc("set_competition_deadlines", {
        p_competition_id: competitionId,
        p_submission_deadline: resolve(scheduleDraft.submission, scheduleDraft.opened.submission, scheduleDraft.stored.submission),
        p_voting_deadline: resolve(scheduleDraft.voting, scheduleDraft.opened.voting, scheduleDraft.stored.voting),
        // What the form opened with, so a save cannot undo another admin's change.
        p_expected_submission_deadline: scheduleDraft.stored.submission,
        p_expected_voting_deadline: scheduleDraft.stored.voting,
      });
      if (saveError) throw saveError;
      setScheduleDraft(null);
      setDeadlinesMessage("Deadlines saved.");
      refresh();
    } catch (failure) {
      setDeadlinesError(localizedFailure("Unable to save deadlines: {error}", failure));
    } finally {
      setSavingDeadlines(false);
    }
  }

  async function refreshReviewResults() {
    const [review, categories] = await Promise.all([
      client.rpc("get_admin_review_results", { p_competition_id: competitionId }),
      client.rpc("get_admin_review_category_results", { p_competition_id: competitionId }),
    ]);
    if (review.error) throw review.error;
    if (categories.error) throw categories.error;
    setReviewResults((review.data || []) as AdminReviewResult[]);
    setReviewCategories((categories.data || []) as AdminCategoryResult[]);
  }

  async function sendStartNotifications() {
    const { data, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (!data.session) throw new Error("Authentication required");
    const response = await fetch(`/api/competitions/${encodeURIComponent(competitionId)}/start`, {
      method: "POST",
      headers: { Authorization: ["Bearer", data.session.access_token].join(" ") },
    });
    const result = await response.json();
    if (!response.ok || result.started !== true) {
      throw new Error(result.error || "Unable to open submissions. Please try again.");
    }
    const pending = result.notificationsSent !== true;
    setNotificationsPending(pending);
    setNotificationMessage(pending
      ? "Submissions are open, but some emails could not be sent. Retry notifications."
      : "Submissions are open. Notification emails sent.");
  }

  async function retryStartNotifications() {
    if (transitioning) return;
    setTransitioning(true);
    setTransitionError(null);
    try {
      await sendStartNotifications();
    } catch (failure) {
      setTransitionError(localizedFailure("Unable to send competition notifications: {error}", failure));
      refresh();
    } finally {
      setTransitioning(false);
    }
  }

  async function sendPushNotifications() {
    if (session.access_token.startsWith("demo-")) return;
    setSendingPush(true);
    try {
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError || !data.session) throw new Error("Authentication required");
      const response = await fetch(`/api/competitions/${encodeURIComponent(competitionId)}/push`, {
        method: "POST",
        headers: { Authorization: ["Bearer", data.session.access_token].join(" ") },
        signal: AbortSignal.timeout(30_000),
      });
      const result = await response.json();
      // Optional server configuration must not turn a completed phase change into a failure.
      setPushPending(response.status !== 503 && (!response.ok || result.notificationsSent !== true));
    } catch {
      setPushPending(true);
    } finally {
      setSendingPush(false);
    }
  }

  async function advance() {
    const step = nextTransition[competitionStatus];
    if (!step || transitioning || !window.confirm(t(step.confirm))) return;
    setTransitioning(true);
    setTransitionError(null);
    try {
      if (competitionStatus === "draft" && notifyMembers) {
        await sendStartNotifications();
      } else {
        const { error: transitionFailure } = await client.rpc("transition_competition", {
          p_competition_id: competitionId,
          p_target_status: step.target,
        });
        if (transitionFailure) throw transitionFailure;
      }
      await sendPushNotifications();
      setNotifyMembers(false);
      refresh();
    } catch (failure) {
      setTransitionError(localizedFailure(step.error, failure));
      if (competitionStatus === "draft" && notifyMembers) refresh();
    } finally {
      setTransitioning(false);
    }
  }

  async function revert() {
    const step = previousTransition[competitionStatus];
    if (!step || transitioning || !window.confirm(t(step.confirm))) return;
    setTransitioning(true);
    setTransitionError(null);
    try {
      const { error: transitionFailure } = await client.rpc("transition_competition", {
        p_competition_id: competitionId,
        p_target_status: step.target,
      });
      if (transitionFailure) throw transitionFailure;
      await sendPushNotifications();
      refresh();
    } catch (failure) {
      setTransitionError(localizedFailure(step.error, failure));
    } finally {
      setTransitioning(false);
    }
  }

  async function disqualify(entry: AdminReviewResult) {
    const reason = reasons[entry.entry_id]?.trim();
    if (!reason || workingEntry) return;
    const disposition = dispositions[entry.entry_id] || "exclude";
    if (disposition === "remove_content"
      && !window.confirm(t("Remove this entry's title and content? The entry and moderation audit remain, but it cannot be reinstated."))) return;
    setWorkingEntry(entry.entry_id);
    setError("");
    setActionMessage("");
    try {
      const { error: disqualifyError } = await client.rpc("disqualify_competition_entry", {
        p_competition_id: competitionId,
        p_entry_id: entry.entry_id,
        p_reason: reason,
        p_disposition: disposition,
      });
      if (disqualifyError) throw disqualifyError;
      let cleanupFailure = "";
      if (disposition === "remove_content") {
        const submission = entries.find((item) => item.id === entry.entry_id);
        setEntries((current) => current.map((item) => item.id === entry.entry_id
          ? { ...item, title: t("Content removed"), media_keys: [], submission_text: null }
          : item));
        if (submission?.media_keys.length) {
          const { error: removeError } = await client.storage
            .from("competition-submissions")
            .remove(submission.media_keys);
          if (removeError) {
            setPendingMediaCleanup((current) => ({ ...current, [entry.entry_id]: submission.media_keys }));
            cleanupFailure = t("The entry was hidden, but private image cleanup failed. Retry cleanup below.");
          }
        }
      }
      await refreshReviewResults();
      setReasons((current) => ({ ...current, [entry.entry_id]: "" }));
      if (cleanupFailure) setError(cleanupFailure);
    } catch (reviewError) {
      setError(localizedFailure("Unable to disqualify entry: {error}", reviewError));
    } finally {
      setWorkingEntry("");
    }
  }

  async function retryMediaCleanup(entryId: string) {
    const keys = pendingMediaCleanup[entryId];
    if (!keys?.length) return;
    const { error: cleanupError } = await client.storage.from("competition-submissions").remove(keys);
    if (cleanupError) {
      setError(localizedFailure("Unable to remove private images: {error}", cleanupError));
      return;
    }
    setPendingMediaCleanup((current) => {
      const next = { ...current };
      delete next[entryId];
      return next;
    });
    setError("");
  }

  async function reinstate(entry: AdminReviewResult) {
    const reason = reasons[entry.entry_id]?.trim();
    if (!reason || workingEntry) return;
    setWorkingEntry(entry.entry_id);
    setError("");
    try {
      const { error: reinstateError } = await client.rpc("reinstate_competition_entry", {
        p_competition_id: competitionId,
        p_entry_id: entry.entry_id,
        p_reason: reason,
      });
      if (reinstateError) throw reinstateError;
      await refreshReviewResults();
      setReasons((current) => ({ ...current, [entry.entry_id]: "" }));
    } catch (reviewError) {
      setError(localizedFailure("Unable to reinstate entry: {error}", reviewError));
    } finally {
      setWorkingEntry("");
    }
  }

  async function saveSchedule() {
    try {
      const { error: scheduleError } = await client.rpc("set_competition_results_schedule", {
        p_competition_id: competitionId,
        p_publish_at: publishAt ? new Date(publishAt).toISOString() : null,
      });
      if (scheduleError) throw scheduleError;
      setActionMessage(publishAt ? "Publication schedule saved." : "Scheduled publication cancelled.");
      refresh();
    } catch (scheduleError) {
      setError(localizedFailure("Unable to save publication schedule: {error}", scheduleError));
    }
  }

  async function publishResults() {
    if (publishing) return;
    setPublishing(true);
    setError("");
    setActionMessage("");
    try {
      const { error: publishError } = await client.rpc("publish_competition_results", {
        p_competition_id: competitionId,
      });
      if (publishError) throw publishError;
      setCompetitionStatus("results_published");
      setReviewResults(null);
      setActionMessage("Results published. Group members can now view the final rankings and identities.");
      await sendPushNotifications();
    } catch (publishError) {
      setError(localizedFailure("Unable to publish results: {error}", publishError));
    } finally {
      setPublishing(false);
    }
  }

  if (loading) return <p role="status">{t("Loading admin submissions…")}</p>;
  // In member view a group admin sees what members see here.
  if (forbidden || memberView) {
    return (
      <Card title={t("Admin access required")}>
        <p>{t("Only group administrators can manage this competition.")}</p>
        <ButtonLink href={`/competition/${encodeURIComponent(competitionId)}`}>{t("View competition")}</ButtonLink>
      </Card>
    );
  }
  if (error && !competition) return <p role="alert"><ErrorText error={error} /></p>;
  const step = nextTransition[competitionStatus];
  const previousStep = previousTransition[competitionStatus];

  const attendeeName = (userId: string) =>
    attendees.find((attendee) => attendee.user_id === userId)?.display_name || t("Participant");

  const tabs = availableAdminTabs(competitionStatus);
  // The URL alone decides the tab, so Back/Forward, links and same-page
  // navigation all select what they show; no ?tab= means the status default.
  const tab = resolveAdminTab(searchParams.get("tab"), competitionStatus);
  const tabLabels: Record<AdminTab, { label: string; count?: number; icon: IconName }> = {
    overview: { label: t("Overview"), icon: "gauge" },
    attendees: { label: t("Attendees"), count: attendees.length, icon: "people" },
    entries: { label: t("Entries"), count: entries.length, icon: "images" },
    results: { label: t("Results"), icon: "trophy" },
    settings: { label: t("Settings"), icon: "settings" },
  };
  function selectTab(next: AdminTab) {
    // Replace rather than push: switching tabs should not fill the Back button's
    // history. A null state lets Next.js sync useSearchParams and keep its own
    // routing data; passing history.state on would skip that sync.
    const params = new URLSearchParams(window.location.search);
    params.set("tab", next);
    window.history.replaceState(null, "", `?${params}${window.location.hash}`);
  }
  const panel = (id: AdminTab, children: ReactNode) => tabs.includes(id) && (
    <TabPanel idPrefix="competition-admin" id={id} selected={tab === id}>{children}</TabPanel>
  );

  return (
    <div className="space-y-6">
      {competition && (
        <Breadcrumbs items={[...competitionCrumbs(competitionId, competition, groupId, t), { label: t("Manage") }]} />
      )}
      {/* Shared by every tab: which competition, its status, and the next phase change. */}
      <Card
        title={competition?.name || t("Competition status")}
        wrapAction
        action={<p><span className="sr-only">{t("Status:")} </span><StatusBadge status={competitionStatus} /></p>}
      >
        {/* Without anything to show, the card stays a compact title row. */}
        {(transitionError || competitionStatus === "draft" || notificationMessage || notificationsPending || pushPending || step) && <>
        {transitionError && <p role="alert"><ErrorText error={transitionError} /></p>}
        {competitionStatus === "draft" && (
          <div>
            {!session.access_token.startsWith("demo-") && (
              <label className="mb-3 flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  checked={notifyMembers}
                  disabled={transitioning}
                  onChange={(event) => setNotifyMembers(event.target.checked)}
                  className="h-11 w-11 shrink-0 accent-indigo-600"
                />
                {t("Email existing group members when submissions open")}
              </label>
            )}
            <p className="text-sm text-slate-600">
              {t(session.access_token.startsWith("demo-")
                ? "Email notifications are unavailable in the demo."
                : "Optional. No notification emails are sent by default.")}
            </p>
          </div>
        )}
        {/* A failed delivery is a message with its retry button beside it. */}
        {(notificationMessage || notificationsPending) && (
          <div className="flex items-center justify-between gap-3">
            {notificationMessage && <p role="status" className="text-sm">{t(notificationMessage)}</p>}
            {notificationsPending && (
              <IconButton icon={transitioning ? "pending" : "retry"} aria-label={t(transitioning ? "Updating…" : "Retry notifications")} disabled={transitioning} onClick={() => void retryStartNotifications()} />
            )}
          </div>
        )}
        {pushPending && (
          <div className="flex items-center justify-between gap-3">
            <p role="status" className="text-sm">{t("Some push notifications are pending. Retry delivery.")}</p>
            <IconButton icon={sendingPush ? "pending" : "retry"} aria-label={t("Retry push notifications")} disabled={sendingPush || transitioning || publishing} onClick={() => void sendPushNotifications()} />
          </div>
        )}
        {/* The next phase is one short button; its name is the whole action (which
            contains the visible label), and what changes is its description. */}
        {step && (
          <div>
            <Button
              aria-label={t(transitioning ? "Updating…" : step.action)}
              aria-describedby="competition-next-step-hint"
              title={`${t(step.action)}. ${t(step.hint)}`}
              disabled={transitioning}
              onClick={() => void advance()}
              className="gap-2 whitespace-nowrap"
            >
              <Icon name={transitioning ? "pending" : step.icon} className="size-5 shrink-0" />
              <span>{t(transitioning ? "Updating…" : step.label)}</span>
            </Button>
            <p id="competition-next-step-hint" className="sr-only">{t(step.hint)}</p>
          </div>
        )}
        </>}
      </Card>

      <TabList label={t("Competition admin sections")} idPrefix="competition-admin" selected={tab} onSelect={selectTab}
        tabs={tabs.map((id) => ({ id, ...tabLabels[id] }))} />

      {panel("overview", (
        <Card title={t("Progress")}>
          {competition && <Deadlines competition={competition} />}
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3">
            {[
              { label: "Joined", count: participationProgress?.joined_count ?? 0 },
              { label: "Submitted", count: attendees.filter((attendee) => attendee.has_submission).length },
              { label: "Has voted", count: attendees.filter((attendee) => attendee.has_voted).length },
            ].map(({ label, count }) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs font-medium">{t(label)}</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{count}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
            <div>
              <p className="text-sm font-medium">
                {t(participationProgress?.participant_count === 1 ? "Submission completion: {complete} of {expected} participant" : "Submission completion: {complete} of {expected} participants", {
                  complete: participationProgress?.submitted_count ?? 0,
                  expected: participationProgress?.participant_count ?? 0,
                })}
              </p>
              <progress
                aria-label={t(participationProgress?.participant_count === 1 ? "Submission completion: {complete} of {expected} participant" : "Submission completion: {complete} of {expected} participants", {
                  complete: participationProgress?.submitted_count ?? 0,
                  expected: participationProgress?.participant_count ?? 0,
                })}
                value={participationProgress?.submitted_count ?? 0}
                max={Math.max(participationProgress?.participant_count ?? 0, 1)}
                className="mt-1 h-2 w-full accent-indigo-600"
              />
            </div>
            <div>
              <p className="text-sm font-medium">
                {t(participationProgress?.eligible_voter_count === 1 ? "Complete ballots: {complete} of {eligible} eligible voter" : "Complete ballots: {complete} of {eligible} eligible voters", {
                  complete: participationProgress?.complete_ballot_count ?? 0,
                  eligible: participationProgress?.eligible_voter_count ?? 0,
                })}
              </p>
              <progress
                aria-label={t(participationProgress?.eligible_voter_count === 1 ? "Complete ballots: {complete} of {eligible} eligible voter" : "Complete ballots: {complete} of {eligible} eligible voters", {
                  complete: participationProgress?.complete_ballot_count ?? 0,
                  eligible: participationProgress?.eligible_voter_count ?? 0,
                })}
                value={participationProgress?.complete_ballot_count ?? 0}
                max={Math.max(participationProgress?.eligible_voter_count ?? 0, 1)}
                className="mt-1 h-2 w-full accent-indigo-600"
              />
            </div>
          </div>
          <CompetitionReminders
            competitionId={competitionId}
            phase={competitionStatus}
            version={attempt}
            busy={transitioning || publishing}
          />
          {/* Stepping back is rare, so it waits here rather than beside the next step. */}
          {previousStep && (
            <div className="flex justify-end border-t border-slate-100 pt-4">
              <Button variant="secondary" title={t(previousStep.action)} disabled={transitioning} onClick={() => void revert()} className="gap-2">
                <Icon name={transitioning ? "pending" : "undo"} className="size-5 shrink-0" />
                <span>{t(transitioning ? "Updating…" : previousStep.action)}</span>
              </Button>
            </div>
          )}
        </Card>
      ))}

      {panel("attendees", (
        <Card title={t("Competition attendees")}>
          <p className="text-sm">{t("Group members and anyone who has submitted or voted, with how each takes part in this competition.")}</p>
          {attendees.length ? (
            <ul className="grid gap-3 sm:grid-cols-2">
              {attendees.map((attendee) => (
                <li key={attendee.user_id} className="rounded border border-slate-200 p-3">
                  <p className="break-words font-semibold">{attendee.display_name || t("Participant")}</p>
                  <p className="text-sm text-slate-600">
                    {t(attendee.role === "admin" ? "Admin" : attendee.role === "member" ? "Member" : "Former member")}
                    {" · "}{t(competitionRoles[attendee.user_id] === "participant" ? "Participant"
                      : competitionRoles[attendee.user_id] === "audience" ? "Audience" : "Not taking part")}
                    {" · "}{t(attendee.has_submission ? "Submitted" : "No submission")}
                    {" · "}{t(attendee.has_voted ? "Has voted" : "Has not voted")}
                  </p>
                </li>
              ))}
            </ul>
          ) : <p>{t("No attendees are involved yet.")}</p>}
        </Card>
      ))}

      {panel("entries", (
        <Card title={t("Private submission review")}>
          {entries.length ? (
            <ul className="grid gap-4 md:grid-cols-2">
              {entries.map((entry) => (
                <li key={entry.id} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-4">
                  <h3 className="break-words font-semibold">{entry.title}</h3>
                  <p className="break-words text-sm text-slate-600">{t("Submitted by {name}", { name: attendeeName(entry.creator_id) })}</p>
                  {competition?.submission_type === "text" ? (
                    <SubmissionText text={entry.submission_text} />
                  ) : (
                    <MediaGallery client={client} mediaKeys={entry.media_keys} label={t("Submission image")} />
                  )}
                </li>
              ))}
            </ul>
          ) : <p>{t("No submissions have been received.")}</p>}
        </Card>
      ))}

      {panel("results", (
        <>
          {competitionStatus === "voting" && (
            <Card title={t("Preliminary rankings (admins only)")}>
              <p>{t("Preliminary rankings appear here once voting closes.")}</p>
            </Card>
          )}
          {competitionStatus === "results_published" && (
            <Card title={t("Results published")}>
              {actionMessage && <p role="status">{t(actionMessage)}</p>}
              <p>{t("Group members can see the final rankings on the competition page.")}</p>
              <ButtonLink href={`/competition/${encodeURIComponent(competitionId)}`}>{t("View competition")}</ButtonLink>
            </Card>
          )}
          {reviewResults && (
            <Card title={t("Preliminary rankings (admins only)")}>
              <p>{t("Review the preliminary rankings below, then publish the final results.")}</p>
              <p>{t("Scores average absolute points across categories equally. Ties share a rank; only complete ballots count.")}</p>
              <ul className="space-y-4">
                {reviewResults.map((entry) => (
                  <li key={entry.entry_id} className="rounded border border-slate-200 p-4">
                    <h3 className="break-words font-semibold">
                      {entry.rank === null ? t("Not ranked") : t("Rank {rank}", { rank: entry.rank })}: {entry.title}
                    </h3>
                    <p className="break-words text-sm text-slate-600">{t("Submitted by {name}", { name: attendeeName(entry.creator_id) })}</p>
                    {!entry.is_disqualified && (
                      <p>{entry.score === null ? t("No complete ballots") : `${formatPoints(entry.score, locale)} ${t(entry.score === 1 ? "point" : "points")}`}
                        {" · "}{t(entry.vote_count === 1 ? "1 complete ballot" : "{count} complete ballots", { count: entry.vote_count })}</p>
                    )}
                    {entry.is_disqualified && (
                      <p>
                        {entry.content_removed ? t("Content removed") : `${t("Disqualified")} (${t(entry.disqualification_display)})`}: {entry.disqualification_reason}
                        {entry.disqualified_by && ` · ${t("Admin {name}", { name: attendeeName(entry.disqualified_by) })}`}
                        {entry.disqualified_at && ` · ${formatDateTime(entry.disqualified_at)}`}
                      </p>
                    )}
                    {entry.is_disqualified && !entry.content_removed && (
                      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
                        <label className="min-w-0">{t("Reason for reinstatement")}
                          <input
                            maxLength={488}
                            value={reasons[entry.entry_id] || ""}
                            onChange={(event) => setReasons((current) => ({
                              ...current, [entry.entry_id]: event.target.value,
                            }))}
                            className="mt-1 block w-full rounded border border-slate-300 p-2"
                          />
                        </label>
                        <IconButton
                          icon="reinstate"
                          aria-label={t("Reinstate entry")}
                          disabled={!reasons[entry.entry_id]?.trim() || workingEntry !== ""}
                          onClick={() => void reinstate(entry)}
                        />
                      </div>
                    )}
                    {pendingMediaCleanup[entry.entry_id]?.length > 0 && (
                      <IconButton icon="retry" aria-label={t("Retry private image cleanup")} onClick={() => void retryMediaCleanup(entry.entry_id)} />
                    )}
                    {!entry.is_disqualified && (
                      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto]">
                        <label className="col-span-2 min-w-0 sm:col-span-1">{t("Disqualification reason")}
                          <input
                            maxLength={500}
                            value={reasons[entry.entry_id] || ""}
                            onChange={(event) => setReasons((current) => ({
                              ...current, [entry.entry_id]: event.target.value,
                            }))}
                            className="mt-1 block w-full rounded border border-slate-300 p-2"
                          />
                        </label>
                        <label className="min-w-0">{t("Result handling")}
                          <select
                            value={dispositions[entry.entry_id] || "exclude"}
                            onChange={(event) => setDispositions((current) => ({
                              ...current,
                              [entry.entry_id]: event.target.value as "exclude" | "bottom" | "remove_content",
                            }))}
                            className="mt-1 block min-h-11 w-full rounded border border-slate-300 p-2"
                          >
                            <option value="exclude">{t("Exclude from results")}</option>
                            <option value="bottom">{t("Show as disqualified at bottom")}</option>
                            <option value="remove_content">{t("Remove inappropriate content")}</option>
                          </select>
                        </label>
                        <IconButton
                          icon={workingEntry === entry.entry_id ? "pending" : "disqualify"}
                          tone="danger"
                          aria-label={t(workingEntry === entry.entry_id ? "Disqualifying…" : "Disqualify")}
                          disabled={!reasons[entry.entry_id]?.trim() || workingEntry !== ""}
                          onClick={() => void disqualify(entry)}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {reviewCategories.filter((category) => category.rank === 1).length > 0 && (
                <section className="mt-6 space-y-2">
                  <h3 className="text-lg font-semibold">{t("Preliminary category winners")}</h3>
                  {reviewCategories.filter((category) => category.rank === 1).map((winner) => (
                    <p key={`${winner.category_id}:${winner.entry_id}`}>
                      {winner.category_name}: {winner.title} ({attendeeName(winner.creator_id)}) — {formatPoints(winner.score, locale)} {t(winner.score === 1 ? "point" : "points")}
                    </p>
                  ))}
                </section>
              )}
              {actionMessage && <p role="status">{t(actionMessage)}</p>}
              {/* Publish now, or schedule it: both finish the review above. */}
              <div className="space-y-2 border-t border-slate-100 pt-4">
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1">{t("Schedule results publication")}
                    <input
                      type="datetime-local"
                      value={publishAt}
                      onChange={(event) => setPublishAt(event.target.value)}
                      className="mt-1 block w-full rounded border border-slate-300 p-2"
                    />
                  </label>
                  <IconButton icon="save" tone="primary" aria-label={t("Save publication schedule")} onClick={() => void saveSchedule()} />
                </div>
                <p className="text-sm text-slate-600">{t("Change the time or leave it blank to cancel the schedule. You can update it any time before publication.")}</p>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <p className="text-sm font-medium">{t("Publish final results")}</p>
                <IconButton icon={publishing ? "pending" : "trophy"} tone="primary" aria-label={t(publishing ? "Publishing…" : "Publish final results")} disabled={publishing || workingEntry !== ""} onClick={() => void publishResults()} />
              </div>
            </Card>
          )}
        </>
      ))}

      {panel("settings", competition && (
        <>
        <Card
          title={t("Competition details")}
          action={!detailsDraft && competition.status === "draft" && groupId ? (
            <IconLink
              icon="edit"
              aria-label={t("Edit draft")}
              href={`/group/${encodeURIComponent(groupId)}?editCompetition=${encodeURIComponent(competitionId)}#competitions`}
            />
          ) : !detailsDraft && (
            <IconButton icon="edit" aria-label={t("Edit competition details")} onClick={() => {
              setDetailsDraft({ name: competition.name, description: competition.description ?? "", rules: competition.rules ?? "", maxSubmissionImages: competition.max_submission_images ?? MAX_MEDIA_FILES, topic: topicOf(competition.topic), openedTopic: topicOf(competition.topic) });
              setDetailsError(null);
              setDetailsMessage("");
            }} />
          )}
        >
          {competitionStatus === "draft" && (
            <p>{t("Edit scoring categories, event type, and deadlines before opening submissions.")}</p>
          )}
          {detailsDraft ? (
            <form onSubmit={saveDetails} className="space-y-4" aria-busy={savingDetails}>
              <fieldset disabled={savingDetails} className="space-y-4">
                <label className="block">{t("Competition name")}
                  <input required maxLength={100} value={detailsDraft.name} onChange={(event) => setDetailsDraft({ ...detailsDraft, name: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                </label>
                <ThemeSelect value={detailsDraft.topic} onChange={(topic) => setDetailsDraft({ ...detailsDraft, topic })} />
                <label className="block">{t("Description (optional)")}
                  <textarea maxLength={10000} rows={3} value={detailsDraft.description} onChange={(event) => setDetailsDraft({ ...detailsDraft, description: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                </label>
                <label className="block">{t("Rules (optional)")}
                  <textarea maxLength={10000} rows={4} value={detailsDraft.rules} onChange={(event) => setDetailsDraft({ ...detailsDraft, rules: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                </label>
                {competition.submission_type !== "text" && (
                  <label className="block">{t("Maximum photos per entry")}
                    <input type="number" inputMode="numeric" required min={1} max={20} value={detailsDraft.maxSubmissionImages} onChange={(event) => setDetailsDraft({ ...detailsDraft, maxSubmissionImages: Number(event.target.value) })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                  </label>
                )}
                <div className="flex justify-end gap-2">
                  <IconButton icon="cancel" aria-label={t("Cancel edit")} onClick={() => { setDetailsDraft(null); setDetailsError(null); }} />
                  <IconButton type="submit" icon={savingDetails ? "pending" : "save"} tone="primary" aria-label={t(savingDetails ? "Saving…" : "Save details")} />
                </div>
              </fieldset>
              {detailsError && <p role="alert"><ErrorText error={detailsError} /></p>}
            </form>
          ) : (
            <>
              <CompetitionDetails competition={competition} categories={competitionCategories} />
              {!competition.description && !competition.rules && (
                <p className="text-sm">{t("Description and rules have not been added yet.")}</p>
              )}
            </>
          )}
          {detailsMessage && <p role="status">{t(detailsMessage)}</p>}
        </Card>

        {/* A running competition's deadlines; a draft's are edited with the rest of the draft. */}
        {["submission", "voting", "review_pending"].includes(competition.status) && (
        <Card
          title={t("Deadlines")}
          action={!scheduleDraft && (
            <IconButton icon="edit" aria-label={t("Edit deadlines")} onClick={() => {
              const opened = { submission: localDateTime(competition.submission_deadline), voting: localDateTime(competition.voting_deadline) };
              setScheduleDraft({ ...opened, opened, stored: { submission: competition.submission_deadline, voting: competition.voting_deadline } });
              setDeadlinesError(null);
              setDeadlinesMessage("");
            }} />
          )}
        >
          {scheduleDraft ? (
            <form onSubmit={saveDeadlines} className="space-y-4" aria-busy={savingDeadlines}>
              <fieldset disabled={savingDeadlines} className="space-y-4">
                <label className="block">{t("Submission deadline")}
                  <input
                    type="datetime-local"
                    value={scheduleDraft.submission}
                    disabled={competition.status !== "submission"}
                    onChange={(event) => setScheduleDraft({ ...scheduleDraft, submission: event.target.value })}
                    className="mt-1 block w-full rounded border border-slate-300 p-2 disabled:bg-slate-50"
                  />
                </label>
                <label className="block">{t("Voting deadline")}
                  <input
                    type="datetime-local"
                    value={scheduleDraft.voting}
                    onChange={(event) => setScheduleDraft({ ...scheduleDraft, voting: event.target.value })}
                    className="mt-1 block w-full rounded border border-slate-300 p-2"
                  />
                </label>
                <p className="text-sm text-slate-600">{t(competition.status === "submission"
                  ? "Leave a deadline blank to close that phase yourself."
                  : "The submission deadline can only be changed while submissions are open. Leave the voting deadline blank to close voting yourself.")}</p>
                <div className="flex justify-end gap-2">
                  <IconButton icon="cancel" aria-label={t("Cancel edit")} onClick={() => { setScheduleDraft(null); setDeadlinesError(null); }} />
                  <IconButton type="submit" icon={savingDeadlines ? "pending" : "save"} tone="primary" aria-label={t(savingDeadlines ? "Saving…" : "Save deadlines")} />
                </div>
              </fieldset>
              {deadlinesError && <p role="alert"><ErrorText error={deadlinesError} /></p>}
            </form>
          ) : competition.submission_deadline || competition.voting_deadline ? (
            <Deadlines competition={competition} />
          ) : (
            <p className="text-sm">{t("No deadlines are set. Phases change only when you change them.")}</p>
          )}
          {deadlinesMessage && <p role="status">{t(deadlinesMessage)}</p>}
        </Card>
        )}
        </>
      ))}
      {error && <p role="alert"><ErrorText error={error} /></p>}
    </div>
  );
}
