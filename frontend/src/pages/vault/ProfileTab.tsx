// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { SaveBar } from "../../components/FormExtras";
import { LoadError, StaleNotice } from "../../components/Load";
import { Field, FullPageLoader, Notice, TextAreaField } from "../../components/ui";
import { errorMessage, fieldErrors } from "../../lib/api";
import { useDraft } from "../../lib/drafts";
import { useProfile, useVaultMutations, type Profile } from "../../lib/vault";

export function ProfileTab() {
  const profile = useProfile();
  if (profile.isPending) return <FullPageLoader />;
  if (!profile.data) return <LoadError error={profile.error} onRetry={profile.refetch} />;
  return (
    <>
      <StaleNotice query={profile} />
      <ProfileForm initial={profile.data} />
    </>
  );
}

function ProfileForm({ initial }: { initial: Profile }) {
  const m = useVaultMutations();
  // No copy in the browser: contact details are encrypted on the server and stay there.
  const draft = useDraft<Profile>(null, initial);
  const values = draft.value;
  const [saved, setSaved] = useState(false);
  const errs = fieldErrors(m.saveProfile.error);

  const set = (k: keyof Profile) => (v: string) => {
    setSaved(false);
    draft.set((cur) => ({ ...cur, [k]: v }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    try {
      draft.done(await m.saveProfile.mutateAsync(values));
      setSaved(true);
    } catch {
      // shown below
    }
  }

  return (
    <form onSubmit={submit} className="stack">
      <div className="form-grid">
        <Field label="Full name" value={values.full_name} maxLength={200} onChange={(e) => set("full_name")(e.target.value)} />
        <Field
          label="City and region"
          value={values.location_text}
          maxLength={200}
          onChange={(e) => set("location_text")(e.target.value)}
        />
        <div className="span-2">
          <Field
            label="Headline"
            value={values.headline}
            maxLength={200}
            placeholder="For example: Security engineer focused on detection"
            onChange={(e) => set("headline")(e.target.value)}
          />
        </div>
        <div className="span-2">
          <TextAreaField
            label="Summary"
            rows={4}
            value={values.summary}
            maxLength={4000}
            onChange={(e) => set("summary")(e.target.value)}
          />
        </div>
        <Field
          label="Email"
          type="email"
          value={values.email}
          maxLength={320}
          autoComplete="email"
          error={errs.email}
          onChange={(e) => set("email")(e.target.value)}
        />
        <Field
          label="Phone"
          type="tel"
          value={values.phone}
          maxLength={50}
          autoComplete="tel"
          onChange={(e) => set("phone")(e.target.value)}
        />
        <div className="span-2">
          <Field
            label="Mailing address (optional)"
            value={values.address}
            maxLength={300}
            autoComplete="street-address"
            hint="Most resumes only need a city."
            onChange={(e) => set("address")(e.target.value)}
          />
        </div>
      </div>
      {m.saveProfile.error ? <Notice>{errorMessage(m.saveProfile.error)}</Notice> : null}
      <SaveBar
        dirty={draft.dirty}
        busy={m.saveProfile.isPending}
        label="Save profile"
        saved={saved ? "Profile saved." : null}
        onDiscard={draft.reset}
      />
    </form>
  );
}
