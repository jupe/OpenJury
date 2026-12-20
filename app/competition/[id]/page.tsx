import AuthBoundary from "@/components/AuthBoundary";
import { EntryWorkspace } from "@/components/EntryWorkspace";
import { LocalizedText } from "@/lib/i18n";

export default async function CompetitionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // Signed in, the competition's own name heads the page once it has loaded.
  return (
    // signedOutInApp: the installed app shows the heading above sign-in too.
    <AuthBoundary signedOutInApp signedOut={<h1 className="text-3xl font-bold"><LocalizedText message="Competition" /></h1>}>
      <EntryWorkspace competitionId={id} />
    </AuthBoundary>
  );
}
