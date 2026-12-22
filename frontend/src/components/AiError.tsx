// SPDX-License-Identifier: Apache-2.0
import { Link } from "react-router-dom";
import { ApiError, errorMessage } from "../lib/api";
import { Notice } from "./ui";

/** An error from something AI did, with the way to fix it when a setting is missing. */
export function AiError({ error }: { error: unknown }) {
  const price = error instanceof ApiError && error.code === "price_unknown";
  return (
    <Notice>
      {errorMessage(error)}{" "}
      {price ? <Link to="/settings/ai">Add the price of your model in AI settings</Link> : null}
    </Notice>
  );
}
