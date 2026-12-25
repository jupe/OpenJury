"use client";

import EmptyState from "@/components/EmptyState";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useAuth } from "@/components/AuthBoundary";
import { useRealtimeUpdates } from "@/lib/useRealtimeUpdates";
import AddButton from "@/components/AddButton";
import Button from "@/components/Button";
import Card from "@/components/Card";
import IconButton, { IconLink } from "@/components/IconButton";
import { CompetitionCard, type Progress, type SubmissionType } from "@/components/CompetitionCard";
import MediaGallery from "@/components/MediaGallery";
import DateTimeInput from "@/components/DateTimeInput";
import ThemeSelect from "@/components/ThemeSelect";
import { optionsProblem, parseOptions } from "@/lib/favourites";
import { acceptedImage, fitImage, MEDIA_BUCKET, uploadVoteImage } from "@/lib/media";
import { topicOf, type Topic } from "@/lib/topics";
import type { MyResult } from "@/lib/placing";
import type { CompetitionRoleName } from "@/components/Membership";
import { failureMessage } from "@/lib/errors";
import { useLocale } from "@/lib/i18n";
import { useEffectiveGroupRole } from "@/components/PlatformAdmin";

type CompetitionError = { message: string; error?: string };

type Competition = {
  id: string;
  name: string;
  description: string | null;
  rules: string | null;
  max_submission_images?: number;
  submission_type?: SubmissionType;
  vote_image_key?: string | null;
  allow_participant_voting: boolean;
  event_type: "live" | "remote";
  status: string;
  topic?: string | null;
  submission_deadline: string | null;
  voting_deadline: string | null;
  results_publish_at: string | null;
  // Row-level security returns only the signed-in user's own role row.
  competition_participants?: { role: CompetitionRoleName }[] | null;
};

/** The competition's latest scheduled date; undated competitions sort last. */
function latestDate(competition: Competition) {
  const date = competition.voting_deadline ?? competition.submission_deadline ?? competition.results_publish_at;
  return date ? Date.parse(date) : Number.MIN_SAFE_INTEGER;
}

function statusOrder(status: string) {
  if (status === "draft") return 0;
  if (status === "results_published") return 2;
  return 1;
}

type CategoryDraft = { name: string; max_score: number };
type CompetitionDraft = {
  id: string | null;
  name: string;
  description: string;
  rules: string;
  allowParticipantVoting: boolean;
  eventType: "live" | "remote";
  submissionDeadline: string;
  votingDeadline: string;
  resultsPublishAt: string;
  maxSubmissionImages: number;
  submissionType: SubmissionType;
  /** Vote-only: one option per line. */
  options: string;
  /** Vote-only: the saved picture, and the one picked to replace it. */
  imageKey: string | null;
  image: File | null;
  topic: Topic;
  categories: CategoryDraft[];
};

function emptyDraft(): CompetitionDraft {
  return {
    id: null,
    name: "",
    description: "",
    rules: "",
    allowParticipantVoting: false,
    eventType: "remote",
    submissionDeadline: "",
    votingDeadline: "",
    resultsPublishAt: "",
    maxSubmissionImages: 5,
    submissionType: "photo",
    options: "",
    imageKey: null,
    image: null,
    topic: "other",
    categories: [{ name: "", max_score: 5 }],
  };
}

function toLocalInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function toTimestamp(value: string) {
  return value ? new Date(value).toISOString() : null;
}

function SetupLabel({ label, htmlFor, help, children, action }: {
  label: string;
  htmlFor?: string;
  help: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const { t } = useLocale();
  const helpId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <div className="flex items-center gap-1">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="flex min-w-0 items-center gap-3">{children}{t(label)}</label>
        ) : <span className="font-semibold">{t(label)}</span>}
        <button
          type="button"
          aria-label={t("Help: {field}", { field: t(label) })}
          aria-expanded={expanded}
          aria-controls={helpId}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-xs font-semibold">?</span>
        </button>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      <p id={helpId} hidden={!expanded} className="mb-2 rounded-xl bg-slate-100 p-3 text-sm text-slate-600">{t(help)}</p>
    </>
  );
}

type Client = ReturnType<typeof useAuth>["client"];

/** What a draft or template is scored on: its categories, or a vote-only competition's options. */
async function loadScoring(client: Client, competition: Competition) {
  if (competition.submission_type === "vote_only") {
    const { data, error } = await client.rpc("get_vote_options", { p_competition_id: competition.id });
    return { error, categories: [], options: ((data || []) as { title: string }[]).map((option) => option.title).join("\n") };
  }
  const { data, error } = await client.from("categories")
    .select("name,max_score")
    .eq("competition_id", competition.id)
    .order("name");
  return { error, categories: (data || []) as CategoryDraft[], options: "" };
}

export function CompetitionManager({ groupId, visible = true }: {
  groupId: string;
  /** False while another tab covers the list: an edit still loading then must not open its dialog. */
  visible?: boolean;
}) {
  const { t } = useLocale();
  const { client, session } = useAuth();
  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [myResults, setMyResults] = useState<Record<string, MyResult>>({});
  const [now, setNow] = useState(() => Date.now());
  // The real role is kept; member view hides admin tools without reloading.
  const [groupRole, setGroupRole] = useState<string | null>(null);
  const isAdmin = useEffectiveGroupRole(groupRole) === "admin";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CompetitionError | null>(null);
  const [saveError, setSaveError] = useState<CompetitionError | null>(null);
  const [deleteError, setDeleteError] = useState<CompetitionError | null>(null);
  const [competitionToRemove, setCompetitionToRemove] = useState<Competition | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [editError, setEditError] = useState<CompetitionError | null>(null);
  const [templateError, setTemplateError] = useState<CompetitionError | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [loadingTemplate, setLoadingTemplate] = useState(false);
  const [draft, setDraft] = useState<CompetitionDraft>(emptyDraft);
  const [attempt, setAttempt] = useState(0);
  const formDialog = useRef<HTMLDialogElement>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const templateRequest = useRef(0);
  const autoEditCompetition = useRef<string | null>(null);
  const editRequest = useRef(0);
  const imageRequest = useRef(0);
  const [preparingImage, setPreparingImage] = useState(false);
  // A modal opened inside a hidden tab would be invisible and still block the page.
  useEffect(() => {
    if (!visible) editRequest.current += 1;
  }, [visible]);
  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setCompetitions([]);
    setProgress({});
    setGroupRole(null);
    setAttempt((value) => value + 1);
  }, []);

  useRealtimeUpdates(client, session.user.id, groupId, refresh);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const [membership, result, progressResult, placesResult] = await Promise.all([
          client.from("group_members")
            .select("role")
            .eq("group_id", groupId)
            .eq("user_id", session.user.id)
            .abortSignal(controller.signal)
            .maybeSingle(),
          client.from("competitions")
            .select("id,name,description,rules,max_submission_images,submission_type,vote_image_key,allow_participant_voting,event_type,status,topic,submission_deadline,voting_deadline,results_publish_at,competition_participants(role)")
            .eq("group_id", groupId)
            .order("name")
            .abortSignal(controller.signal),
          client.rpc("get_group_competition_progress", { p_group_id: groupId }).abortSignal(controller.signal),
          // Optional, like progress: cards without it just leave out the user's place.
          client.rpc("get_my_competition_results").abortSignal(controller.signal).then((places) => places, () => ({ data: null, error: true })),
        ]);
        if (!active) return;
        if (membership.error) setError({ message: "Unable to check group access: {error}", error: membership.error.message });
        else if (result.error) setError({ message: "Unable to load competitions: {error}", error: result.error.message });
        else {
          setGroupRole(membership.data?.role ?? null);
          // Progress is a summary: without it the cards still list every competition.
          setProgress(Object.fromEntries(((progressResult.error ? [] : progressResult.data) as Progress[] | null ?? [])
            .map((row) => [row.competition_id, row])));
          setMyResults(Object.fromEntries(((placesResult.error ? [] : placesResult.data) as MyResult[] | null ?? [])
            .map((row) => [row.competition_id, row])));
          setNow(Date.now());
          setCompetitions([...(result.data || [])].sort((a, b) =>
            statusOrder(a.status) - statusOrder(b.status) || latestDate(b) - latestDate(a),
          ));
        }
      } catch {
        if (active) setError({ message: "Unable to load competitions. Please try again." });
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [client, groupId, session.user.id, attempt]);

  // Keeps "closes in 20 minutes" current while the list stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Links such as the mobile Competitions tab land on this list once it has loaded.
  useEffect(() => {
    if (!loading && window.location.hash === "#competitions") {
      document.getElementById("competitions")?.scrollIntoView({ block: "start" });
    }
  }, [loading]);

  function newCompetition() {
    templateRequest.current += 1;
    setEditError(null);
    setTemplateError(null);
    setTemplateId("");
    setLoadingTemplate(false);
    setDraft(emptyDraft());
    setEditing(false);
    setSaveError(null);
    formDialog.current?.showModal();
  }

  async function selectTemplate(id: string) {
    const request = ++templateRequest.current;
    setTemplateId(id);
    setTemplateError(null);
    if (!id) {
      setDraft(emptyDraft());
      return;
    }

    const template = competitions.find((competition) =>
      competition.id === id && competition.status === "results_published",
    );
    if (!template) return;

    setLoadingTemplate(true);
    try {
      const { categories, options, error: queryError } = await loadScoring(client, template);
      if (request !== templateRequest.current) return;
      if (queryError) {
        setTemplateError({ message: "Unable to load competition template: {error}", error: queryError.message });
        setTemplateId("");
        return;
      }
      setDraft((current) => ({
        ...emptyDraft(),
        // The file input keeps showing a picture picked before the template.
        image: current.image,
        description: template.description ?? "",
        rules: template.rules ?? "",
        allowParticipantVoting: template.allow_participant_voting ?? false,
        eventType: template.event_type,
        maxSubmissionImages: template.max_submission_images ?? 5,
        submissionType: template.submission_type ?? "photo",
        topic: topicOf(template.topic),
        options,
        categories: categories.length ? categories : [{ name: "", max_score: 5 }],
      }));
    } catch {
      if (request === templateRequest.current) {
        setTemplateError({ message: "Unable to load competition template. Please try again." });
        setTemplateId("");
      }
    } finally {
      if (request === templateRequest.current) setLoadingTemplate(false);
    }
  }

  // Closing by Cancel, Escape, or a successful save discards the unsaved form.
  function resetForm() {
    templateRequest.current += 1;
    setTemplateId("");
    setTemplateError(null);
    setLoadingTemplate(false);
    imageRequest.current += 1;
    setPreparingImage(false);
    setDraft(emptyDraft());
    setEditing(false);
    setSaveError(null);
  }

  const editCompetition = useCallback(async (competition: Competition) => {
    const request = ++editRequest.current;
    setLoadingEdit(true);
    setEditError(null);
    setSaveError(null);
    try {
      const { categories, options, error: queryError } = await loadScoring(client, competition);
      if (request !== editRequest.current) return;
      if (queryError) {
        setEditError({ message: "Unable to load scoring categories: {error}", error: queryError.message });
        return;
      }
      setDraft({
        id: competition.id,
        name: competition.name,
        description: competition.description ?? "",
        rules: competition.rules ?? "",
        allowParticipantVoting: competition.allow_participant_voting ?? false,
        eventType: competition.event_type,
        submissionDeadline: toLocalInput(competition.submission_deadline),
        votingDeadline: toLocalInput(competition.voting_deadline),
        resultsPublishAt: toLocalInput(competition.results_publish_at),
        maxSubmissionImages: competition.max_submission_images ?? 5,
        submissionType: competition.submission_type ?? "photo",
        topic: topicOf(competition.topic),
        options,
        imageKey: competition.vote_image_key ?? null,
        image: null,
        categories: categories.length ? categories : [{ name: "", max_score: 5 }],
      });
      setEditing(true);
      formDialog.current?.showModal();
    } catch {
      if (request === editRequest.current) setEditError({ message: "Unable to load scoring categories. Please try again." });
    } finally {
      setLoadingEdit(false);
    }
  }, [client]);

  useEffect(() => {
    if (loading || !isAdmin) return;
    const competitionId = new URLSearchParams(window.location.search).get("editCompetition");
    if (!competitionId || autoEditCompetition.current === competitionId) return;
    const competition = competitions.find((item) => item.id === competitionId && item.status === "draft");
    if (!competition) return;
    autoEditCompetition.current = competitionId;
    queueMicrotask(() => void editCompetition(competition));
  }, [competitions, editCompetition, isAdmin, loading]);

  async function saveCompetition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || preparingImage) return;
    const voteOnly = draft.submissionType === "vote_only";
    const problem = voteOnly && optionsProblem(parseOptions(draft.options));
    if (problem) {
      setSaveError({ message: problem });
      return;
    }
    if (
      !voteOnly
      && draft.submissionDeadline
      && draft.votingDeadline
      && new Date(draft.votingDeadline) <= new Date(draft.submissionDeadline)
    ) {
      setSaveError({ message: "Voting deadline must be after the submission deadline." });
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      setEditError(null);
      const shared = {
        p_competition_id: draft.id,
        p_group_id: groupId,
        p_name: draft.name.trim(),
        p_description: draft.description.trim() || null,
        p_rules: draft.rules.trim() || null,
        p_event_type: draft.eventType,
        p_voting_deadline: toTimestamp(draft.votingDeadline),
        p_results_publish_at: toTimestamp(draft.resultsPublishAt),
        p_topic: draft.topic,
      };
      const { data: savedId, error: rpcError } = voteOnly ? await client.rpc("save_vote_only_draft", {
        ...shared,
        p_options: parseOptions(draft.options),
      }) : await client.rpc("save_draft_competition", {
        ...shared,
        p_allow_participant_voting: draft.allowParticipantVoting,
        p_submission_deadline: toTimestamp(draft.submissionDeadline),
        p_max_submission_images: draft.maxSubmissionImages,
        p_submission_type: draft.submissionType,
        p_categories: draft.categories.map((category) => ({
          name: category.name.trim(),
          max_score: category.max_score,
        })),
      });
      if (rpcError) {
        setSaveError({ message: "Unable to save competition: {error}", error: rpcError.message });
        return;
      }
      // Cleanup is best effort: a leftover picture is private and out of use.
      const discard = (key: string | null) => key
        ? client.storage.from(MEDIA_BUCKET).remove([key]).then(() => undefined, () => undefined) : undefined;
      if (voteOnly && draft.image) {
        try {
          const key = await uploadVoteImage(client, savedId as string, draft.image, draft.imageKey);
          const { data: replaced, error: imageError } = await client.rpc("set_competition_vote_image", {
            p_competition_id: savedId, p_image_key: key,
          });
          if (imageError) {
            await discard(key);
            throw imageError;
          }
          await discard(replaced as string | null);
        } catch (failure) {
          // Shown on the page: saving the draft refreshes the list, which can close the form meanwhile.
          setEditError({ message: "The draft was saved, but its picture was not: {error}", error: failureMessage(failure) });
        }
      } else if (!voteOnly) {
        await discard(draft.imageKey);
      }
      formDialog.current?.close();
      resetForm();
      setLoading(true);
      setAttempt((value) => value + 1);
    } catch {
      setSaveError({ message: "Unable to save competition. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  async function pickImage(file: File | undefined) {
    if (!file) return;
    setSaveError(null);
    // Large photos are resized first; a newer pick or a closed form drops the result.
    const request = ++imageRequest.current;
    setPreparingImage(true);
    const image = await fitImage(file);
    if (request !== imageRequest.current) return;
    setPreparingImage(false);
    if (!acceptedImage(image)) {
      setDraft((current) => ({ ...current, image: null }));
      setSaveError({ message: "Choose JPEG, PNG, WebP, HEIC, or HEIF images no larger than 10 MB each." });
      return;
    }
    setDraft((current) => ({ ...current, image }));
  }

  function openRemoveDialog(competition: Competition) {
    setDeleteError(null);
    setCompetitionToRemove(competition);
    removeDialog.current?.showModal();
  }

  async function deleteCompetition() {
    if (deletingId || !competitionToRemove || !isAdmin) return;
    const competition = competitionToRemove;
    setDeletingId(competition.id);
    setDeleteError(null);
    try {
      const { error: rpcError } = await client.rpc("delete_competition", {
        p_competition_id: competition.id,
      });
      if (rpcError) {
        setDeleteError({ message: "Unable to remove competition: {error}", error: rpcError.message });
        return;
      }
      if (draft.id === competition.id) {
        setDraft(emptyDraft());
        setEditing(false);
      }
      removeDialog.current?.close();
      setLoading(true);
      setCompetitions([]);
      setAttempt((value) => value + 1);
    } catch {
      setDeleteError({ message: "Unable to remove competition. Please try again." });
    } finally {
      setDeletingId(null);
    }
  }

  const voteOnly = draft.submissionType === "vote_only";
  const pickedImages = useMemo(() => draft.image ? [draft.image] : [], [draft.image]);
  const savedImages = draft.imageKey && !draft.image ? [draft.imageKey] : [];

  // Members cannot read drafts; an admin viewing as a member does not see them either.
  const listed = isAdmin ? competitions : competitions.filter((competition) => competition.status !== "draft");

  return (
    <>
      <Card id="competitions" title={t("Competitions")} action={isAdmin && <AddButton aria-label={t("New competition")} onClick={newCompetition} />}>
        {loading ? <p role="status">{t("Loading competitions…")}</p> : error ? (
          <>
            <p role="alert">{t(error.message, { error: t(error.error ?? "") })}</p>
            <Button onClick={() => { setLoading(true); setError(null); setAttempt((value) => value + 1); }}>{t("Retry competitions")}</Button>
          </>
        ) : listed.length ? (
          <ul className="space-y-4">
            {listed.map((competition) => (
              <CompetitionCard key={competition.id} competition={competition} progress={progress[competition.id]} now={now} myResult={myResults[competition.id]}>
                {isAdmin && (
                  <div className="flex shrink-0">
                    {competition.status === "draft" && (
                      <IconButton icon="edit" disabled={loadingEdit} aria-label={t(loadingEdit ? "Loading…" : "Edit draft")} onClick={() => void editCompetition(competition)} />
                    )}
                    <IconLink
                      icon="gauge"
                      href={`/competition/${encodeURIComponent(competition.id)}/admin`}
                      aria-label={t("Manage {name}", { name: competition.name })}
                    />
                    <IconButton
                      icon="remove"
                      tone="danger"
                      disabled={deletingId !== null || saving || loadingEdit}
                      aria-label={t(deletingId === competition.id ? "Working…" : "Remove {name}", { name: competition.name })}
                      onClick={() => openRemoveDialog(competition)}
                    />
                  </div>
                )}
              </CompetitionCard>
            ))}
          </ul>
        ) : (
          <EmptyState icon="trophy" tint="music"><p>{t("No competitions have been created for this group yet.")}</p></EmptyState>
        )}
        {editError && <p role="alert">{t(editError.message, { error: t(editError.error ?? "") })}</p>}
      </Card>

      {isAdmin && (
        <dialog
          ref={removeDialog}
          aria-labelledby="remove-competition-title"
          aria-describedby="remove-competition-warning"
          onCancel={(event) => { if (deletingId) event.preventDefault(); }}
          onClose={() => { setCompetitionToRemove(null); setDeleteError(null); }}
          className="app-dialog m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-5 shadow-xl"
        >
          <div className="space-y-4" aria-busy={deletingId !== null}>
            <h2 id="remove-competition-title" className="text-lg font-semibold break-words">
              {t("Remove competition “{name}”?", { name: competitionToRemove?.name ?? "" })}
            </h2>
            <p id="remove-competition-warning" className="text-slate-600 break-words">
              {t("Remove “{name}” and permanently delete its competition data? This cannot be undone.", { name: competitionToRemove?.name ?? "" })}
            </p>
            {deleteError && <p role="alert">{t(deleteError.message, { error: t(deleteError.error ?? "") })}</p>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" autoFocus disabled={deletingId !== null} onClick={() => removeDialog.current?.close()} className="min-h-12 cursor-pointer rounded-xl px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100">{t("Cancel")}</button>
              <Button className="bg-red-700 hover:bg-red-800 active:bg-red-900" disabled={deletingId !== null} onClick={() => void deleteCompetition()}>
                {t(deletingId ? "Working…" : "Remove competition")}
              </Button>
            </div>
          </div>
        </dialog>
      )}

      {isAdmin && (
        <dialog ref={formDialog} aria-labelledby="competition-form-title" onClose={resetForm} className="app-dialog m-auto max-h-[calc(100dvh-2rem)] w-[min(42rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-5 shadow-xl">
          <form onSubmit={saveCompetition} className="space-y-4" aria-busy={saving}>
            <div className="flex items-center justify-between gap-3">
              <h2 id="competition-form-title" className="text-lg font-semibold">{t(editing ? "Edit draft competition" : "Create a draft competition")}</h2>
              <IconButton icon="cancel" aria-label={t("Close")} disabled={saving} onClick={() => formDialog.current?.close()} />
            </div>
            {!editing && (
              <div>
                <label htmlFor="competition-template" className="block">{t("Use a past competition as a template")}</label>
                <select
                  id="competition-template"
                  value={templateId}
                  disabled={loadingTemplate}
                  onChange={(event) => void selectTemplate(event.target.value)}
                  className="mt-1 block w-full rounded border border-slate-300 p-2"
                >
                  <option value="">{t("Start from scratch")}</option>
                  {competitions.filter((competition) => competition.status === "results_published").map((competition) => (
                    <option key={competition.id} value={competition.id}>{competition.name}</option>
                  ))}
                </select>
                <p className="mt-1 text-sm text-slate-600">{t("Copies rules, categories, and settings. Dates, entrants, submissions, and ballots are not copied.")}</p>
                {loadingTemplate && <p role="status">{t("Loading template…")}</p>}
                {templateError && <p role="alert">{t(templateError.message, { error: t(templateError.error ?? "") })}</p>}
              </div>
            )}
            <label className="block">{t("Competition name")}
              <input required maxLength={100} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
            </label>
            <ThemeSelect value={draft.topic} onChange={(topic) => setDraft({ ...draft, topic })} />
            <div>
              <SetupLabel label="Description (optional)" htmlFor="competition-description" help="Tell members what the competition is about, such as the theme, location, or what to submit. You can update the description and rules later." />
              <textarea id="competition-description" maxLength={10000} rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
            </div>
            <div>
              <SetupLabel label="Rules (optional)" htmlFor="competition-rules" help="Explain who can enter, what is allowed, and how entries will be judged. Ask members to avoid names or identifying marks so voting stays blind." />
              <textarea id="competition-rules" maxLength={10000} rows={4} value={draft.rules} onChange={(event) => setDraft({ ...draft, rules: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
            </div>
            <label className="block">{t("Submission format")}
              <select value={draft.submissionType} onChange={(event) => setDraft({ ...draft, submissionType: event.target.value as SubmissionType })} className="mt-1 block w-full rounded border border-slate-300 p-2">
                <option value="photo">{t("Photos")}</option>
                <option value="text">{t("Text")}</option>
                <option value="vote_only">{t("Vote only")}</option>
              </select>
            </label>
            <p className="text-sm text-slate-600">{t(voteOnly
              ? "You add a picture and the options, and every group member votes for their three favourites. Nobody submits entries."
              : "Submission format is fixed once submissions open.")}</p>
            {voteOnly && (
              <>
                <div className="space-y-2">
                  <label htmlFor="competition-vote-image" className="block">{t("Picture")}</label>
                  <input
                    id="competition-vote-image"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                    aria-describedby="competition-vote-image-help"
                    onChange={(event) => void pickImage(event.target.files?.[0])}
                    className="block w-full text-sm file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-xl file:border-0 file:bg-indigo-50 file:px-4 file:font-semibold file:text-indigo-700"
                  />
                  <p id="competition-vote-image-help" className="text-sm text-slate-600">{t("Shows what is being voted on, such as a box of chocolates. Needed before voting opens.")}</p>
                  {(pickedImages.length > 0 || savedImages.length > 0) && (
                    <MediaGallery client={client} mediaKeys={savedImages} pendingFiles={pickedImages} label={t("Picture")} />
                  )}
                </div>
                <div>
                  <label htmlFor="competition-options" className="block">{t("Options, one per line")}</label>
                  <textarea id="competition-options" required rows={6} value={draft.options} aria-describedby="competition-options-count" onChange={(event) => setDraft({ ...draft, options: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                  <p id="competition-options-count" className="mt-2 text-sm text-slate-600">{t("{count} options. Voters see them in this order.", { count: parseOptions(draft.options).length })}</p>
                </div>
              </>
            )}
            {draft.submissionType === "photo" && (
              <div>
                <SetupLabel label="Maximum photos per entry" htmlFor="competition-photos" help="Choose 1–20 photos per entry. Each photo can be up to 10 MB. This limit is fixed once submissions open." />
                <input id="competition-photos" type="number" inputMode="numeric" required min={1} max={20} value={draft.maxSubmissionImages} onChange={(event) => setDraft({ ...draft, maxSubmissionImages: Number(event.target.value) })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
              </div>
            )}
            {!voteOnly && <div>
              <SetupLabel label="Allow participants to vote" htmlFor="competition-participant-voting" help="Participants can score other entries, never their own. This setting is fixed once submissions open.">
                <input id="competition-participant-voting" type="checkbox" checked={draft.allowParticipantVoting} onChange={(event) => setDraft({ ...draft, allowParticipantVoting: event.target.checked })} className="h-5 w-5" />
              </SetupLabel>
            </div>}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <SetupLabel label="Event type" htmlFor="competition-event-type" help="Remote competitions can advance automatically at their deadlines when scheduled processing is configured. Live competitions are advanced by an admin. Both use blind voting." />
                <select id="competition-event-type" value={draft.eventType} onChange={(event) => setDraft({ ...draft, eventType: event.target.value as "live" | "remote" })} className="mt-1 block w-full rounded border border-slate-300 p-2">
                  <option value="remote">{t("Remote")}</option>
                  <option value="live">{t("Live")}</option>
                </select>
              </div>
              {!voteOnly && <div>
                <SetupLabel label="Submission deadline" htmlFor="competition-submission-deadline" help="Optional. Set the last time members can submit or edit an entry, in your local time zone. Leave blank to close submissions manually." />
                <DateTimeInput id="competition-submission-deadline" value={draft.submissionDeadline} onChange={(submissionDeadline) => setDraft({ ...draft, submissionDeadline })} clearLabel={t("Remove submission deadline")} />
              </div>}
              <div>
                <SetupLabel label="Voting deadline" htmlFor="competition-voting-deadline" help={voteOnly
                  ? "Optional. Set the last time members can vote or change their vote, in your local time zone. Results are reviewed before publication."
                  : "Optional. Set the last time voters can save or revise scores, in your local time zone. It must be after the submission deadline if both are set. Results are reviewed before publication."} />
                <DateTimeInput id="competition-voting-deadline" value={draft.votingDeadline} onChange={(votingDeadline) => setDraft({ ...draft, votingDeadline })} clearLabel={t("Remove voting deadline")} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="competition-results-publish-at">{t("Results publication time (optional)")}</label>
                <DateTimeInput id="competition-results-publish-at" value={draft.resultsPublishAt} onChange={(resultsPublishAt) => setDraft({ ...draft, resultsPublishAt })} clearLabel={t("Remove results publication time")} />
              </div>
            </div>
            <p className="text-sm text-slate-600">{t("The scheduled publication time is used after voting closes and review is complete. You can change it during review.")}</p>
            {!voteOnly && <fieldset className="space-y-3">
              <legend className="sr-only">{t("Scoring categories")}</legend>
              <SetupLabel label="Scoring categories" help="Add at least one category, such as Taste, Creativity, or Presentation. Give each a unique name and a maximum score from 1 to 5. Overall scores average each category's points equally, so a higher maximum allows a category to contribute more points. Scoring settings are fixed once submissions open." action={
                <AddButton aria-label={t("Add category")} onClick={() => setDraft({
                  ...draft,
                  categories: [...draft.categories, { name: "", max_score: 5 }],
                })} />
              } />
              {draft.categories.map((category, index) => (
                <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 sm:grid-cols-[1fr_8rem_auto]">
                  <label className="col-span-2 block sm:col-span-1">{t("Category name")}
                    <input required maxLength={100} value={category.name} onChange={(event) => setDraft({
                      ...draft,
                      categories: draft.categories.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item),
                    })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                  </label>
                  <label className="block">{t("Maximum score")}
                    <input type="number" inputMode="numeric" required min={1} max={5} value={category.max_score} onChange={(event) => setDraft({
                      ...draft,
                      categories: draft.categories.map((item, itemIndex) => itemIndex === index ? { ...item, max_score: Number(event.target.value) } : item),
                    })} className="mt-1 block w-full rounded border border-slate-300 p-2" />
                  </label>
                  {draft.categories.length > 1 ? (
                    <IconButton icon="remove" tone="danger" aria-label={t("Remove category")} onClick={() => setDraft({
                      ...draft,
                      categories: draft.categories.filter((_, itemIndex) => itemIndex !== index),
                    })} />
                  ) : <span aria-hidden className="size-12 shrink-0" />}
                </div>
              ))}
            </fieldset>}
            {saveError && <p role="alert">{t(saveError.message, { error: t(saveError.error ?? "") })}</p>}
            <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => formDialog.current?.close()}>{t("Cancel")}</Button>
              <Button type="submit" disabled={saving || preparingImage} className="sm:min-w-56 sm:text-base">{t(saving ? "Saving…" : editing ? "Save draft" : "Create competition")}</Button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
