// SPDX-License-Identifier: Apache-2.0
import { Link } from "react-router-dom";
import { useReady, type ReadyItem } from "../lib/ready";
import { AiError } from "./AiError";
import { DocIcon, MailIcon, MicIcon } from "./icons";
import { Menu, type MenuItem } from "./Menu";
import { Button, DoneMark } from "./ui";

const VERB = { resume: "Write", cover_letter: "Write", prep: "Prepare" } as const;
const MAKE = { resume: "Write a resume", cover_letter: "Write a cover letter", prep: "Prepare for the interview" } as const;
const OPEN = { resume: "Open the resume", cover_letter: "Open the cover letter", prep: "Open interview prep" } as const;
const ICON = { resume: DocIcon, cover_letter: MailIcon, prep: MicIcon } as const;

function moreItems(item: ReadyItem, aiOn: boolean): MenuItem[] {
  const verb = VERB[item.key];
  return [
    ...(item.to ? [{ label: `${verb} a new one`, onSelect: () => void item.make("rules") }] : []),
    ...(aiOn ? [{ label: `${verb} ${item.to ? "a new one" : "it"} with AI`, onSelect: () => void item.make("ai") }] : []),
    ...item.versions.slice(1).map((v) => ({ label: v.label, to: v.to })),
  ];
}

/** Resume, cover letter and interview prep for one job, as list rows that say what's done. */
export function ReadyRows({
  postingId,
  applicationId,
  marks,
}: {
  postingId?: string;
  applicationId?: string;
  /** Show a done mark in front of each one. */
  marks?: boolean;
}) {
  const ready = useReady({ postingId, applicationId });
  return (
    <>
      {ready.items.map((item) => {
        // Until it's known what exists already, writing could make a second copy.
        const more = ready.pending ? [] : moreItems(item, ready.aiOn);
        return (
          <li key={item.key}>
            {marks ? <DoneMark done={Boolean(item.to)} /> : null}
            <div className="grow">
              <div className="row-title">{item.name}</div>
              <div className="muted small">{ready.pending ? "Checking..." : item.detail}</div>
            </div>
            {item.to ? (
              <Link className="btn btn-secondary btn-sm" to={item.to} aria-label={`Open ${item.name.toLowerCase()}`}>
                Open
              </Link>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                busy={item.busy}
                disabled={ready.pending}
                aria-label={MAKE[item.key]}
                onClick={() => void item.make("rules")}
              >
                {VERB[item.key]}
              </Button>
            )}
            {more.length ? <Menu label={`More for ${item.name.toLowerCase()}`} items={more} /> : null}
          </li>
        );
      })}
      {ready.error ? (
        <li>
          <AiError error={ready.error} />
        </li>
      ) : null}
    </>
  );
}

/** The same three, as a row of buttons under a posting. */
export function ReadyButtons({ postingId }: { postingId: string }) {
  const ready = useReady({ postingId });
  return (
    <div className="stack-sm">
      <div className="row">
        {ready.items.map((item) => {
          const Icon = ICON[item.key];
          return item.to ? (
            <Link key={item.key} className="btn btn-secondary btn-sm" to={item.to}>
              <Icon />
              {OPEN[item.key]}
            </Link>
          ) : (
            <Button
              key={item.key}
              variant="secondary"
              size="sm"
              busy={item.busy}
              disabled={ready.pending}
              onClick={() => void item.make("rules")}
            >
              <Icon />
              {MAKE[item.key]}
            </Button>
          );
        })}
      </div>
      {ready.error ? <AiError error={ready.error} /> : null}
    </div>
  );
}
