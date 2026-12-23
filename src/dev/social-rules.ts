/**
 * What Apple refuses on the social endpoints, as seen on a real account. The
 * mock applies the same rules, and the tests load Friends against them.
 */
export type SocialRefusal = { status: 400; code: "40005" | "40013"; title: string; detail: string };

/**
 * `signAll` is the worst case: every include needs a signature. Only the ones
 * with follow requests are known to; the others haven't been seen either way.
 */
export function socialRefusal(path: string, params: Record<string, unknown>, opts: { signAll?: boolean } = {}): SocialRefusal | null {
  const asked = `${String(params.include ?? "")},${String(params.extend ?? "")}`;
  const signed = path === "/v1/me/social/profile/pending-followers" || /pending-?followers/i.test(asked) || (!!opts.signAll && !!params.include);
  if (signed) return { status: 400, code: "40013", title: "Invalid Request", detail: "This request requires a valid request signature but signature data is invalid" };
  const limit = params.limit === undefined ? 0 : Number(params.limit);
  if (!Number.isInteger(limit) || limit > 50)
    return { status: 400, code: "40005", title: "Invalid Parameter Value", detail: `Value must be an integer less than or equal to 50, but was: ${String(params.limit)}` };
  return null;
}
