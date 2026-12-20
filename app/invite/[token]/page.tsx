import type { Metadata } from "next";
import { headers } from "next/headers";
import { invitePreviewLocale, invitePreviewText } from "@/lib/invite-preview";
import { InvitePageContent } from "@/components/InviteRegistration";
import { LocalizedText } from "@/lib/i18n";

type Props = { params: Promise<{ token: string }> };

// Chat apps such as WhatsApp show this preview when the link is shared.
// Holding the token authorizes seeing the group's name and language, as on the page itself.
async function inviteGroup(token: string): Promise<{ name: string; locale: unknown } | null> {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key || !/^[0-9a-f]{64}$/.test(token)) return null;
  try {
    const response = await fetch(new URL("/rest/v1/rpc/get_invite_preview", url), {
      method: "POST",
      headers: { apikey: key, Authorization: ["Bearer", key].join(" "), "Content-Type": "application/json" },
      body: JSON.stringify({ p_token: token }),
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return null;
    const rows = await response.json() as { group_name?: unknown; default_locale?: unknown }[];
    return typeof rows[0]?.group_name === "string" ? { name: rows[0].group_name, locale: rows[0].default_locale } : null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const [group, requestHeaders] = await Promise.all([inviteGroup(token), headers()]);
  const text = invitePreviewText[invitePreviewLocale(group?.locale, requestHeaders.get("accept-language"))];
  const title = group ? text.named(group.name) : text.unnamed;
  const description = text.description;
  return {
    title,
    description,
    openGraph: { title, description, type: "website" },
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function InvitePage({ params }: Props) {
  const { token } = await params;

  return (
    <>
      <h1 className="text-3xl font-bold"><LocalizedText message="Group invite" /></h1>
      <InvitePageContent token={token} />
    </>
  );
}
