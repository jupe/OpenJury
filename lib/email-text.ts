/*
 * Texts of the emails the server sends itself, in English and Finnish. They are
 * written on the server, outside the client-side locale provider, so they live
 * here rather than in lib/i18n.tsx. Competition start emails are written by the
 * database (claim_competition_start_email) in the group's language.
 */

export type EmailLocale = "en" | "fi";

/** A supported language, Finnish (the default) for anything else. */
export function emailLocale(value: unknown): EmailLocale {
  return value === "en" ? "en" : "fi";
}

type Invitation = { group: string; email: string; link: string; code?: string };

export function groupInvitationEmail(locale: EmailLocale, { group, email, link, code }: Invitation) {
  if (locale === "en") {
    const guidance = code
      ? `Sign-in code: ${code}\nUsing the Home Screen app? Open OpenJury and enter this code.\nUse the email address ${email} when entering the code.`
      : `Using the Home Screen app? Open OpenJury and request a sign-in code inside the app with ${email}.\nThis invitation does not contain a sign-in code.`;
    return {
      subject: "You have been invited to an OpenJury group",
      text: `You have been invited to "${group}" on OpenJury.\n${guidance}\n\nSign in with ${email} to join the group:\n${link}`,
    };
  }
  const guidance = code
    ? `Kirjautumiskoodi: ${code}\nKäytätkö aloitusnäytön sovellusta? Avaa OpenJury ja syötä tämä koodi.\nKäytä sähköpostiosoitetta ${email} koodia syöttäessäsi.`
    : `Käytätkö aloitusnäytön sovellusta? Avaa OpenJury ja pyydä kirjautumiskoodi sovelluksessa osoitteella ${email}.\nTässä kutsussa ei ole kirjautumiskoodia.`;
  return {
    subject: "Sinut on kutsuttu OpenJury-ryhmään",
    text: `Sinut on kutsuttu ryhmään "${group}" OpenJuryssa.\n${guidance}\n\nKirjaudu osoitteella ${email} liittyäksesi ryhmään:\n${link}`,
  };
}

export function emailConfirmationEmail(locale: EmailLocale, code: string) {
  return locale === "en" ? {
    subject: "Confirm your email for OpenJury",
    text: `Your OpenJury confirmation code is ${code}.\nEnter it in Profile within 15 minutes to add this email to your account.\nIf you did not ask for this, ignore this email.`,
  } : {
    subject: "Vahvista sähköpostiosoitteesi OpenJuryyn",
    text: `OpenJuryn vahvistuskoodisi on ${code}.\nSyötä se Profiilissa 15 minuutin kuluessa lisätäksesi tämän osoitteen tiliisi.\nJos et pyytänyt tätä, voit jättää tämän viestin huomiotta.`,
  };
}

type Reminder = { competition: string; group: string; link: string };

/** Sent by an admin's reminder to members who do not get push notifications. */
export function reminderEmail(locale: EmailLocale, phase: string, { competition, group, link }: Reminder) {
  // A subject is a single line.
  const name = competition.replace(/\s+/g, " ").trim();
  const voting = phase === "voting";
  if (locale === "en") {
    return {
      subject: `${voting ? "Reminder to vote" : "Reminder to take part"}: ${name}`,
      text: `${voting
        ? `Voting is open in the competition "${name}" in "${group}", and your vote is still missing or unfinished.`
        : `The competition "${name}" in "${group}" is open. You have not joined it or submitted your entry yet.`
      }\n\nOpen the competition:\n${link}\n\nA group administrator sent this reminder to members who still have something to do.`,
    };
  }
  return {
    subject: `${voting ? "Muistutus äänestää" : "Muistutus osallistua"}: ${name}`,
    text: `${voting
      ? `Kilpailun "${name}" äänestys on käynnissä ryhmässä "${group}", ja äänesi puuttuu tai on kesken.`
      : `Kilpailu "${name}" on avoinna ryhmässä "${group}". Et ole vielä ilmoittautunut mukaan tai lähettänyt ehdotustasi.`
    }\n\nAvaa kilpailu:\n${link}\n\nRyhmän ylläpitäjä lähetti tämän muistutuksen jäsenille, joilta puuttuu vielä jotain.`,
  };
}
