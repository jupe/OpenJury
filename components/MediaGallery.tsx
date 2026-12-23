"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { useAuth } from "@/components/AuthBoundary";
import { Icon } from "@/components/IconButton";
import ImageLightbox from "@/components/ImageLightbox";
import { useLocale } from "@/lib/i18n";
import { MEDIA_BUCKET } from "@/lib/media";

const NO_PENDING_FILES: File[] = [];

/** Private images from storage, and files picked but not yet uploaded, opening in a full-screen gallery. */
export default function MediaGallery({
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
            .from(MEDIA_BUCKET)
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
