# Bluesky Social Badge Support (`v0.2.0`)

Implementation plan for adding Bluesky support to **Subspace Hail & Signature Studio** (`sig.the-lal.net`).

---

## 1. Current Architecture

- **Data model & defaults:** `SignatureData` and `DEFAULT_SIGNATURE` live in `src/utils/signatureCompiler.ts`, alongside `linkedinUrl`, `githubUrl`, and `xUrl`.
- **State & persistence:** `src/App.tsx` holds the active signature in React state (`useState<SignatureData>(DEFAULT_SIGNATURE)`) updated via `updateField`. Saved presets persist in `localStorage` under `the_lal_sig_profiles_v1` and merge onto `DEFAULT_SIGNATURE` on load (`{ ...DEFAULT_SIGNATURE, ...p.data }`), so adding a new optional string field stays backwards-compatible with existing presets without bumping the storage key.
- **Form grid:** Tab 3 (`3. Quote & Legal`, `id="panel-extras"`) renders the social `InputField` controls inside a responsive CSS grid (`grid-cols-1 sm:grid-cols-3` originally).
- **HTML table compiler:** `compileSignatureHtml` renders social links as text-based `bgcolor` table-cell pill badges (no external icon images, immune to image blocking and compatible with Outlook's Word rendering engine, which ignores `border-radius` and `padding` on inline-block anchors).

---

## 2. Design

1. **Model (`src/utils/signatureCompiler.ts`)**
   - Add `blueskyUrl: string` to `SignatureData` and `blueskyUrl: ''` to `DEFAULT_SIGNATURE`.
2. **URL & Handle Normalization (`normalizeBlueskyUrl`)**
   - Support full `https://bsky.app/profile/...` (or `http://`) URLs and scheme-less `bsky.app/...` URLs (upgraded to `https://`), validated with `new URL(...)` to allow only `http:` / `https:`.
   - Reject other explicit URI schemes (`javascript:`, `data:`, etc.) except `did:`.
   - Support bare handles (including custom-domain handles such as `@thepromena.de`, `thepromena.de`, `@picard.bsky.social`) and ATProto DIDs (`did:plc:...`), stripping leading `@` and trailing `/`, rejecting whitespace or paths, and compiling to `https://bsky.app/profile/<handle>`.
3. **Badge Rendering (`compileSignatureHtml`)**
   - Guard with `normalizeBlueskyUrl(data.blueskyUrl ?? '')` so older/partial preset objects behave safely.
   - Emit `{ href, label: 'Bluesky', bg: '#0070e0' }`. `#0070e0` is darkened slightly from brand `#0085ff` so white 11px bold text satisfies WCAG AA contrast (≥ 4.5:1).
4. **Form Grid (`src/App.tsx`)**
   - Switch the social grid from `sm:grid-cols-3` to `sm:grid-cols-2` so LinkedIn, GitHub, X / Social, and Bluesky form a balanced 2×2 grid on `sm:` and above while stacking cleanly at `320px`–`390px`.
   - Add the `Bluesky` `InputField` with a plain-English `InfoTooltip` and a Starfleet-themed placeholder (`@picard.bsky.social or bsky.app/profile/...`).

---

## 3. Verification & Versioning

- **Versioning:** Bump `package.json` and `package-lock.json` from `0.1.1` to `0.2.0` (`npm version 0.2.0 --no-git-tag-version`) and document the change in `IMPROVEMENTS.md`.
- **Checks:**
  - Release gate: `npm run lint && npm run build`.
  - Compiler verification across empty input, full URL, scheme-less URL, `@handle`, bare domain handle, ATProto DID, unsafe `javascript:` scheme, missing property on legacy objects, and all 4 social pills together.
  - Layout verification at mobile (`320px`, `390px`) and desktop (`1280px`) viewports to ensure zero horizontal overflow on both the 2×2 form grid and the 4-pill preview output.
