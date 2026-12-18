import React, { useState, useMemo, useEffect, useRef, useId } from 'react';
import {
  type SignatureData,
  DEFAULT_SIGNATURE,
  type SignatureLayout,
  type AvatarShape,
  compileSignatureHtml,
  wrapSignatureDocument,
  AVATAR_MIN_WIDTH,
  AVATAR_MAX_WIDTH,
} from './utils/signatureCompiler';

/**
 * Structure stored in browser localStorage for saved user signature presets.
 */
interface SavedProfile {
  id: string;
  label: string;
  data: SignatureData;
}

// LocalStorage namespace key for persisting saved signature presets on-device
const STORAGE_KEY = 'the_lal_sig_profiles_v1';

// Web-safe system font stacks supported reliably across desktop and mobile email clients
const FONT_OPTIONS = [
  { label: 'Arial (Universal Safe)', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Verdana (High Legibility)', value: 'Verdana, Geneva, sans-serif' },
  { label: 'Trebuchet MS (Clean Sans)', value: "'Trebuchet MS', Helvetica, sans-serif" },
  { label: 'Georgia (Classic Serif)', value: 'Georgia, Times, serif' },
  { label: 'Courier New (Monospace)', value: "'Courier New', Courier, monospace" },
];

/**
 * Main application component for Subspace Hail & Signature Studio.
 * Provides a zero-upload, client-side split-pane editor and live email client simulator
 * with contextual plain-English tooltips on every field and action for everyday users.
 */
export function App() {
  const [data, setData] = useState<SignatureData>(DEFAULT_SIGNATURE);

  const [activeTab, setActiveTab] = useState<'details' | 'branding' | 'extras'>('details');

  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('light');
  const [simulateBlockedImages, setSimulateBlockedImages] = useState(false);
  const [outputTab, setOutputTab] = useState<'preview' | 'html'>('preview');

  const [toast, setToast] = useState<string | null>(null);

  // Hydrate saved presets from localStorage on initial mount, discarding any
  // malformed entries so a corrupt store cannot crash the app later.
  const [profiles, setProfiles] = useState<SavedProfile[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (p): p is SavedProfile =>
          typeof p === 'object' &&
          p !== null &&
          typeof (p as SavedProfile).id === 'string' &&
          typeof (p as SavedProfile).label === 'string' &&
          typeof (p as SavedProfile).data === 'object' &&
          (p as SavedProfile).data !== null
      );
    } catch {
      return [];
    }
  });
  const [profileName, setProfileName] = useState('');

  // Displays a temporary floating notification banner for 3.2 seconds,
  // replacing any banner already on screen so timers cannot overlap.
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  // Clear the pending toast timer if the component unmounts
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Writes presets to localStorage and reports quota/private-mode failures
  // instead of silently losing the user's saved profiles.
  const persistProfiles = (next: SavedProfile[]): boolean => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return true;
    } catch {
      showToast('Could not save to browser storage — it may be full or blocked in private mode.');
      return false;
    }
  };

  // Compile production HTML table (without blocked-image placeholders)
  const compiledHtml = useMemo(() => compileSignatureHtml(data, false), [data]);

  // Compile live preview HTML table. Reuse the production output when the
  // blocked-image simulation is off so we never compile the same signature twice.
  const previewHtml = useMemo(
    () => (simulateBlockedImages ? compileSignatureHtml(data, true) : compiledHtml),
    [compiledHtml, data, simulateBlockedImages]
  );

  const previewFrameRef = useRef<HTMLIFrameElement>(null);
  const [previewHeight, setPreviewHeight] = useState(320);

  // Self-contained document rendered inside the preview iframe. Kept in its own
  // document so the app's own CSS (Tailwind preflight resets) never leaks into
  // the signature and changes how it would actually look in an email client.
  const previewDoc = useMemo(() => {
    const isLight = previewTheme === 'light';
    const bg = isLight ? '#ffffff' : '#020617';
    const fg = isLight ? '#1e293b' : '#e2e8f0';
    return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>
  html,body{margin:0}
  body{background:${bg};color:${fg};padding:24px;font-family:Arial,Helvetica,sans-serif;-webkit-font-smoothing:antialiased}
  a{color:inherit}
  #sig{display:inline-block;max-width:100%}
</style></head><body><div id="sig">${previewHtml}</div>
<script>
  function report(){
    var h = document.documentElement.scrollHeight;
    parent.postMessage({ type: 'sig-preview-height', height: h }, '*');
  }
  window.addEventListener('load', report);
  report();
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.body);
</script></body></html>`;
  }, [previewHtml, previewTheme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== previewFrameRef.current?.contentWindow) return;
      const payload = event.data as { type?: string; height?: number } | null;
      if (payload?.type === 'sig-preview-height' && typeof payload.height === 'number') {
        setPreviewHeight(Math.max(120, payload.height));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Gmail caps the signature box at roughly 10,000 characters, so warn well before that
  const signatureChars = compiledHtml.length;
  const overSignatureLimit = signatureChars > 10000;

  // Base64 data: URIs are stripped or blocked by Gmail and most Outlook versions
  const hasEmbeddedImage =
    data.avatarUrl.trim().startsWith('data:') || data.bannerUrl.trim().startsWith('data:');

  const htmlByteSize = useMemo(() => new Blob([compiledHtml]).size, [compiledHtml]);

  const updateField = <K extends keyof SignatureData>(key: K, value: SignatureData[K]) => {
    setData((prev) => ({ ...prev, [key]: value }));
  };

  /**
   * Resizes and compresses a local image file entirely in browser memory using HTML5 Canvas,
   * then encodes it as a base64 Data URI so zero files are ever uploaded to a server.
   */
  const handleImageUpload = (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'avatarUrl' | 'bannerUrl',
    maxWidth: number
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onerror = () => showToast('Could not read that image file.');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => showToast('Could not decode that image file.');
      img.onload = () => {
        // Downscale proportionally if the source image exceeds maxWidth
        const scale = Math.min(1, maxWidth / img.width);
        const w = Math.round(img.width * scale) || maxWidth;
        const h = Math.round(img.height * scale) || maxWidth;

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          showToast('Image canvas is unavailable in this browser.');
          return;
        }

        // Formats that support transparency stay as PNG; others are flattened
        // onto white first (JPEG has no alpha, so transparent pixels go black otherwise).
        const supportsAlpha =
          file.type === 'image/png' ||
          file.type === 'image/webp' ||
          file.type === 'image/gif';
        if (!supportsAlpha) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(img, 0, 0, w, h);

        const dataUrl = supportsAlpha
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.86);

        updateField(target, dataUrl);
        showToast(
          `Image embedded locally (${Math.round(dataUrl.length / 1024)} KB) — some clients strip embedded images; a hosted URL is safer.`
        );
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);

    // Reset file input so the same file can be re-selected if needed
    e.target.value = '';
  };

  /**
   * Copies both rich HTML (text/html) and plain-text fallback (text/plain) to the system clipboard.
   * Allows direct Ctrl+V pasting into Gmail, Outlook, and Apple Mail signature editors.
   */
  const handleCopyRichText = async () => {
    try {
      const htmlBlob = new Blob([compiledHtml], { type: 'text/html' });
      const textLines = [
        data.fullName,
        [data.jobTitle, data.companyName].filter(Boolean).join(' — '),
        [data.email, data.mobile || data.phone].filter(Boolean).join(' | '),
      ].filter(Boolean);
      const textBlob = new Blob([textLines.join('\n')], { type: 'text/plain' });
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': htmlBlob,
          'text/plain': textBlob,
        }),
      ]);
      showToast('Copied rendered signature! Paste directly (Ctrl+V) into Gmail, Outlook, or Apple Mail.');
    } catch {
      showToast('Rich clipboard blocked by browser — use "Copy Raw HTML" or select inside preview.');
    }
  };

  /**
   * Copies raw HTML table source code for Exchange/M365 transport rules or HTML-aware mail clients.
   */
  const handleCopyRawHtml = async () => {
    try {
      await navigator.clipboard.writeText(compiledHtml);
      showToast('Copied raw table HTML to clipboard.');
    } catch {
      showToast('Clipboard access was blocked — use "Download .html File" instead.');
    }
  };

  /**
   * Triggers a client-side download of the compiled signature as a standalone .html file.
   */
  const handleDownloadHtml = () => {
    const slug = (data.fullName || 'signature').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const doc = wrapSignatureDocument(compiledHtml, `${data.fullName || 'Email'} Signature`);
    const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-signature.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${slug}-signature.html`);
  };

  /**
   * Saves the current form configuration as a named preset inside browser localStorage.
   */
  const handleSaveProfile = () => {
    const label = profileName.trim() || `${data.fullName || 'Untitled'} (${data.companyName || 'Preset'})`;
    const newEntry: SavedProfile = {
      id: crypto.randomUUID(),
      label,
      data: { ...data },
    };
    const next = [newEntry, ...profiles];
    if (!persistProfiles(next)) return;
    setProfiles(next);
    setProfileName('');
    showToast(`Saved preset "${label}" in browser storage.`);
  };

  /**
   * Removes a saved preset from browser storage, reporting failures instead of
   * optimistically dropping it from the on-screen list.
   */
  const handleDeleteProfile = (id: string, label: string) => {
    const next = profiles.filter((p) => p.id !== id);
    if (!persistProfiles(next)) return;
    setProfiles(next);
    showToast(`Deleted preset "${label}" from browser storage.`);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center text-cyan-400 font-mono font-bold text-sm">
              &lt;/&gt;
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
                Subspace Hail &amp; Signature Studio
                <span className="inline-flex items-center gap-1 text-[11px] font-mono uppercase px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                  Zero Tracking
                  <InfoTooltip placement="bottom" text="Everything runs locally in your browser. Your name, phone number, and images are never uploaded to any server." />
                </span>
              </h1>
              <p className="text-xs text-slate-400">
                Outlook &amp; Gmail Table Compiler &bull; 100% Client-Side
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <a
              href="https://apps.the-lal.net"
              title="Return to the full the-lal.net browser utility directory"
              className="text-slate-400 hover:text-cyan-400 transition-colors"
            >
              &larr; App Showcase
            </a>
          </div>
        </div>
      </header>

      <div role="status" aria-live="polite" className="fixed bottom-5 right-5 z-50 max-w-md">
        {toast && (
          <div className="bg-slate-900 border border-cyan-500/50 text-cyan-200 px-4 py-3 rounded-xl shadow-2xl text-sm">
            {toast}
          </div>
        )}
      </div>

      {/* Split-Pane Studio Workspace (Left: Controls, Right: Live Preview) */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Editor Tabs & Local Presets */}
        <section className="lg:col-span-5 space-y-5">
          <div
            role="tablist"
            aria-label="Signature editor steps"
            onKeyDown={handleTabKeyDown}
            className="grid grid-cols-3 gap-1 p-1 bg-slate-900 border border-slate-800 rounded-xl"
          >
            {(
              [
                {
                  id: 'details',
                  label: '1. Identity',
                  tip: 'Step 1: Enter your name, job title, company, and contact numbers.',
                },
                {
                  id: 'branding',
                  label: '2. Visuals',
                  tip: 'Step 2: Choose your layout, fonts, brand colours, and logo or photo.',
                },
                {
                  id: 'extras',
                  label: '3. Quote & Legal',
                  tip: 'Step 3: Add a favourite quote, social buttons, banner, or legal disclaimer.',
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`panel-${tab.id}`}
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                title={tab.tip}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-cyan-500 text-slate-950 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab 1: Contact & Role Details */}
          {activeTab === 'details' && (
            <div
              id="panel-details"
              role="tabpanel"
              aria-labelledby="tab-details"
              className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InputField
                  label="Full Name"
                  tooltip="Your display name shown at the very top of your email signature in bold."
                  value={data.fullName}
                  onChange={(v) => updateField('fullName', v)}
                  placeholder="Patrick Stewart"
                />
                <InputField
                  label="Job Title"
                  tooltip="Your role or position (e.g., Operations Manager, Director). Leave blank to hide."
                  value={data.jobTitle}
                  onChange={(v) => updateField('jobTitle', v)}
                  placeholder="Commanding Officer"
                />
                <InputField
                  label="Department (Optional)"
                  tooltip="Your team or division name, separated from your title by a clean bullet dot."
                  value={data.department}
                  onChange={(v) => updateField('department', v)}
                  placeholder="USS Enterprise (NCC-1701-D)"
                />
                <InputField
                  label="Company / Organisation"
                  tooltip="Your business or organisation name, highlighted in your chosen Accent colour."
                  value={data.companyName}
                  onChange={(v) => updateField('companyName', v)}
                  placeholder="Starfleet Command"
                />
                <InputField
                  label="Email Address"
                  tooltip="Creates a clickable mailto: link so recipients can email you in one tap."
                  value={data.email}
                  onChange={(v) => updateField('email', v)}
                  placeholder="you@domain.com"
                />
                <InputField
                  label="Website"
                  tooltip="Your website URL. Automatically adds https:// if you omit it."
                  value={data.website}
                  onChange={(v) => updateField('website', v)}
                  placeholder="https://the-lal.net"
                />
                <InputField
                  label="Mobile Phone"
                  tooltip="Creates a tap-to-call link on smartphones. Leave blank to hide the M: row."
                  value={data.mobile}
                  onChange={(v) => updateField('mobile', v)}
                  placeholder="+61 400 000 000"
                />
                <InputField
                  label="Direct / Office Phone"
                  tooltip="Your desk or landline number. Automatically paired beside Mobile if both are filled."
                  value={data.phone}
                  onChange={(v) => updateField('phone', v)}
                  placeholder="07 4700 0000"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <InputField
                    label="Location / Address"
                    tooltip="Your city, state, or street address. Leave blank if you work remotely."
                    value={data.address}
                    onChange={(v) => updateField('address', v)}
                    placeholder="Sector 001, Earth Orbit"
                  />
                </div>
                <InputField
                  label="Tax ID Label"
                  tooltip="The label shown before your tax/registration number, e.g. ABN, VAT, or Tax ID."
                  value={data.taxLabel}
                  onChange={(v) => updateField('taxLabel', v)}
                  placeholder="ABN"
                />
                <InputField
                  label="Tax / ABN (Optional)"
                  tooltip="Your business or tax registration number, displayed neatly below your address. Leave blank to hide."
                  value={data.abn}
                  onChange={(v) => updateField('abn', v)}
                  placeholder="12 345 678 901"
                />
              </div>
            </div>
          )}

          {/* Tab 2: Table Layout, Typography, Colors & Avatar */}
          {activeTab === 'branding' && (
            <div
              id="panel-branding"
              role="tabpanel"
              aria-labelledby="tab-branding"
              className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <div>
                <div className="flex items-center gap-1.5 mb-2">
                  <span id="layout-label" className="text-xs font-medium text-slate-300">
                    Table Layout Structure
                  </span>
                  <InfoTooltip text="Choose how your photo/logo and text are arranged. All three use classic HTML tables that render reliably across Outlook, Gmail and Apple Mail." />
                </div>
                <div role="group" aria-labelledby="layout-label" className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'classic-left',
                        label: 'Left Split',
                        tip: 'Places your logo or headshot on the left with a vertical accent divider line.',
                      },
                      {
                        id: 'banner-top',
                        label: 'Stacked Top',
                        tip: 'Places your logo or headshot above your name—ideal for wide horizontal logos.',
                      },
                      {
                        id: 'minimal-compact',
                        label: 'Minimal Text',
                        tip: 'Clean, compact text-only layout without a divider bar or side image column.',
                      },
                    ] as { id: SignatureLayout; label: string; tip: string }[]
                  ).map((item) => (
                    <button
                      key={item.id}
                      onClick={() => updateField('layout', item.id)}
                      aria-pressed={data.layout === item.id}
                      title={item.tip}
                      className={`py-2 px-3 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                        data.layout === item.id
                          ? 'bg-cyan-500/15 border-cyan-500 text-cyan-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center gap-1.5 mb-1">
                    <label htmlFor="font-stack" className="text-xs font-medium text-slate-300">
                      Email-Safe Font Stack
                    </label>
                    <InfoTooltip text="Web fonts often fail in Outlook and Gmail. These system fonts are pre-installed on Windows, Mac, iOS, and Android." />
                  </div>
                  <select
                    id="font-stack"
                    value={data.fontFamily}
                    onChange={(e) => updateField('fontFamily', e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                  >
                    {FONT_OPTIONS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <ColorField
                    label="Accent"
                    tooltip="Highlight colour used for divider lines, labels (E:, M:, W:), website link, and LinkedIn badge."
                    value={data.accentColor}
                    onChange={(v) => updateField('accentColor', v)}
                  />
                  <ColorField
                    label="Primary"
                    tooltip="Main text colour used for your full name and clickable contact links."
                    value={data.textColor}
                    onChange={(v) => updateField('textColor', v)}
                  />
                  <ColorField
                    label="Muted"
                    tooltip="Secondary grey tone used for job title, address, and quote text."
                    value={data.mutedColor}
                    onChange={(v) => updateField('mutedColor', v)}
                  />
                </div>
              </div>

              {/* Avatar / Logo URL or Client-Side Canvas Compressor */}
              <div className="border-t border-slate-800 pt-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="avatar-url" className="text-xs font-medium text-slate-300">
                      Logo or Headshot (Hosted URL or Local File)
                    </label>
                    <InfoTooltip text="Paste a public HTTPS image link (smallest file size) or upload a photo from your device to embed it directly." />
                  </div>
                  <label className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer font-medium rounded px-1 focus-within:ring-2 focus-within:ring-cyan-400">
                    + Compress Local Image
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(e) => handleImageUpload(e, 'avatarUrl', 240)}
                    />
                  </label>
                </div>
                <input
                  id="avatar-url"
                  type="text"
                  value={data.avatarUrl}
                  onChange={(e) => updateField('avatarUrl', e.target.value)}
                  placeholder="https://yourdomain.com/logo.png"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />

                <div className="grid grid-cols-2 gap-3 items-center">
                  <div>
                    <div className="flex items-center gap-1.5 mb-1">
                      <label htmlFor="avatar-width" className="text-xs text-slate-400">
                        Width: <span className="text-slate-200 font-mono">{data.avatarWidth}px</span>
                      </label>
                      <InfoTooltip text={`Controls the display width of your logo or photo in pixels (${AVATAR_MIN_WIDTH}px to ${AVATAR_MAX_WIDTH}px).`} />
                    </div>
                    <input
                      id="avatar-width"
                      type="range"
                      min={AVATAR_MIN_WIDTH}
                      max={AVATAR_MAX_WIDTH}
                      value={data.avatarWidth}
                      onChange={(e) => updateField('avatarWidth', Number(e.target.value))}
                      className="w-full accent-cyan-500"
                    />
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 mb-1">
                      <span id="corner-shape-label" className="text-xs text-slate-400">Corner Shape</span>
                      <InfoTooltip text="Rounds the corners of your image into a square, soft-rounded card, or full circle." />
                    </div>
                    <div role="group" aria-labelledby="corner-shape-label" className="grid grid-cols-3 gap-1">
                      {(['square', 'rounded', 'circle'] as AvatarShape[]).map((shape) => (
                        <button
                          key={shape}
                          onClick={() => updateField('avatarShape', shape)}
                          aria-pressed={data.avatarShape === shape}
                          title={`Set image corners to ${shape}`}
                          className={`py-1.5 rounded text-[11px] capitalize border cursor-pointer ${
                            data.avatarShape === shape
                              ? 'bg-cyan-500/15 border-cyan-500 text-cyan-300'
                              : 'bg-slate-950 border-slate-800 text-slate-400'
                          }`}
                        >
                          {shape}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: Quote Block, Social Badges, Promotional Banner & Legal Disclaimer */}
          {activeTab === 'extras' && (
            <div
              id="panel-extras"
              role="tabpanel"
              aria-labelledby="tab-extras"
              className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <div className="space-y-3">
                <InputField
                  label="Quote / Motto (Optional)"
                  tooltip="Adds an italic quote or company tagline with a coloured side bar below your contact details."
                  value={data.quoteText ?? ''}
                  onChange={(v) => updateField('quoteText', v)}
                  placeholder="Make it so."
                />
                <InputField
                  label="Quote Attribution (Optional)"
                  tooltip="Optional author or speaker name displayed next to your quote (e.g., Capt. Jean-Luc Picard)."
                  value={data.quoteAuthor ?? ''}
                  onChange={(v) => updateField('quoteAuthor', v)}
                  placeholder="Capt. Jean-Luc Picard"
                />
              </div>

              <div className="border-t border-slate-800 pt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InputField
                  label="LinkedIn URL"
                  tooltip="Adds a clickable LinkedIn badge with an icon and text fallback so it stays readable even when images are blocked."
                  value={data.linkedinUrl}
                  onChange={(v) => updateField('linkedinUrl', v)}
                  placeholder="linkedin.com/in/..."
                />
                <InputField
                  label="GitHub URL"
                  tooltip="Adds a clickable GitHub profile button below your contact info."
                  value={data.githubUrl}
                  onChange={(v) => updateField('githubUrl', v)}
                  placeholder="github.com/..."
                />
                <InputField
                  label="X / Social URL"
                  tooltip="Adds a clickable X / social profile badge."
                  value={data.xUrl}
                  onChange={(v) => updateField('xUrl', v)}
                  placeholder="x.com/..."
                />
                <InputField
                  label="Bluesky"
                  tooltip="Adds a clickable Bluesky profile badge. Paste a full bsky.app profile URL or a bare handle like @name.bsky.social."
                  value={data.blueskyUrl ?? ''}
                  onChange={(v) => updateField('blueskyUrl', v)}
                  placeholder="@picard.bsky.social or bsky.app/profile/..."
                />
              </div>

              <div className="border-t border-slate-800 pt-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <label className="text-xs font-medium text-slate-300">
                      Optional Promotional Banner (420px wide)
                    </label>
                    <InfoTooltip text="Optional wide graphic at the bottom of your signature for events, awards, or booking links." />
                  </div>
                  <label className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer font-medium rounded px-1 focus-within:ring-2 focus-within:ring-cyan-400">
                    + Upload Banner
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(e) => handleImageUpload(e, 'bannerUrl', 840)}
                    />
                  </label>
                </div>
                <input
                  type="text"
                  value={data.bannerUrl}
                  onChange={(e) => updateField('bannerUrl', e.target.value)}
                  placeholder="https://yourdomain.com/banner.png"
                  aria-label="Banner image URL"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <InputField
                  label="Banner Click-Through Link"
                  tooltip="Destination webpage opened when a recipient clicks your promotional banner."
                  value={data.bannerLink}
                  onChange={(v) => updateField('bannerLink', v)}
                  placeholder="https://apps.the-lal.net"
                />
                <InputField
                  label="Banner Alt Text"
                  tooltip="Text shown in place of the banner when images are blocked, and read aloud by screen readers."
                  value={data.bannerAlt}
                  onChange={(v) => updateField('bannerAlt', v)}
                  placeholder="Promotional banner"
                />
              </div>

              <div className="border-t border-slate-800 pt-3">
                <div className="flex items-center gap-1.5 mb-1">
                  <label htmlFor="disclaimer" className="text-xs font-medium text-slate-300">
                    Confidentiality / Legal Footer
                  </label>
                  <InfoTooltip text="Small-print confidentiality or environmental notice at the bottom. Clear the text box to omit it." />
                </div>
                <textarea
                  id="disclaimer"
                  rows={3}
                  value={data.disclaimer}
                  onChange={(e) => updateField('disclaimer', e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>
          )}

          {/* Browser LocalStorage Preset Manager */}
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-300">
                  Local Saved Profiles (Browser Storage)
                </span>
                <InfoTooltip text="Save multiple signatures (e.g. Work, Personal, Side Business) right inside this browser—nothing is sent to the cloud." />
              </div>
              <button
                onClick={() => {
                  if (window.confirm('Reset all fields to the default sample signature? Unsaved changes will be lost.')) {
                    setData(DEFAULT_SIGNATURE);
                  }
                }}
                title="Reset all fields back to the default Starfleet sample signature"
                className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
              >
                Reset Default
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={profileName}
                aria-label="Profile label"
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="Profile label (e.g. Work, Consultant)..."
                title="Give this signature preset a memorable name before saving"
                className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
              <button
                onClick={handleSaveProfile}
                title="Save the current signature settings to this browser"
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-300 cursor-pointer"
              >
                Save
              </button>
            </div>

            {profiles.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {profiles.map((p) => (
                  <div
                    key={p.id}
                    className="inline-flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs"
                  >
                    <button
                      onClick={() => {
                        setData({ ...DEFAULT_SIGNATURE, ...p.data });
                        showToast(`Loaded "${p.label}"`);
                      }}
                      title={`Load the "${p.label}" signature preset into the editor`}
                      className="text-slate-200 hover:text-cyan-400 cursor-pointer"
                    >
                      {p.label}
                    </button>
                    <button
                      onClick={() => handleDeleteProfile(p.id, p.label)}
                      className="text-slate-400 hover:text-rose-400 cursor-pointer ml-1"
                      aria-label={`Delete "${p.label}" preset`}
                    >
                      &times;
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Live Email Client Simulator & Export Actions */}
        <section className="lg:col-span-7 flex flex-col gap-4">
          {/* Simulator Mode & Byte Size Toolbar */}
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Output view"
              onKeyDown={handleTabKeyDown}
              className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800"
            >
              <button
                id="tab-preview"
                role="tab"
                aria-selected={outputTab === 'preview'}
                aria-controls="panel-preview"
                tabIndex={outputTab === 'preview' ? 0 : -1}
                onClick={() => setOutputTab('preview')}
                title="Preview exactly how your signature looks inside a real email message"
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  outputTab === 'preview'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Live Email Canvas
              </button>
              <button
                id="tab-html"
                role="tab"
                aria-selected={outputTab === 'html'}
                aria-controls="panel-html"
                tabIndex={outputTab === 'html' ? 0 : -1}
                onClick={() => setOutputTab('html')}
                title="Inspect the clean, inline-styled HTML table code generated under the hood"
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                  outputTab === 'html'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Compiled Table HTML
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {outputTab === 'preview' && (
                <>
                  <button
                    onClick={() => setPreviewTheme(previewTheme === 'light' ? 'dark' : 'light')}
                    title="Check contrast in both light and dark mode email apps (like Apple Mail and Outlook Dark Mode)"
                    className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    {previewTheme === 'light' ? 'Simulate Dark Mode' : 'Simulate Light Mode'}
                  </button>
                  <button
                    onClick={() => setSimulateBlockedImages((v) => !v)}
                    aria-pressed={simulateBlockedImages}
                    aria-label="Simulate blocked images"
                    title="Test how your signature degrades when corporate firewalls or Outlook block external images by default"
                    className={`px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                      simulateBlockedImages
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                        : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {simulateBlockedImages ? 'Images: Blocked' : 'Test Blocked Images'}
                  </button>
                </>
              )}
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-mono px-2.5 py-1 rounded-md border ${
                  overSignatureLimit
                    ? 'bg-rose-500/10 border-rose-500/40 text-rose-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                {signatureChars.toLocaleString()} chars
                <InfoTooltip
                  text={`Total signature code size: ${signatureChars.toLocaleString()} characters (~${(
                    htmlByteSize / 1024
                  ).toFixed(1)} KB). Gmail caps the signature box at about 10,000 characters—keep it below that.`}
                />
              </span>
            </div>
          </div>

          {/* Persistent warning when an image is embedded as base64 rather than hosted */}
          {hasEmbeddedImage && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs px-3.5 py-2.5 leading-relaxed">
              <strong className="font-semibold">Embedded image detected:</strong> your
              signature contains a locally embedded (base64) image. Gmail and most Outlook
              versions strip or block these when pasted. For the most reliable result, host
              the image somewhere and paste its HTTPS URL instead.
            </div>
          )}

          {/* Interactive Email Client Viewport or Raw HTML Inspector */}
          {outputTab === 'preview' ? (
            <div
              id="panel-preview"
              role="tabpanel"
              aria-labelledby="tab-preview"
              className="rounded-2xl border border-slate-800 overflow-hidden shadow-xl"
            >
              <div className="bg-slate-900 border-b border-slate-800 px-4 py-2.5 flex items-center justify-between text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500/70" />
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500/70" />
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/70" />
                  <span className="ml-2 font-mono text-[11px] text-slate-400">
                    New Message — {previewTheme === 'light' ? 'Light Client' : 'Dark Mode Client'}
                  </span>
                </div>
                {overSignatureLimit ? (
                  <span className="text-rose-400 font-medium">
                    Warning: signature exceeds Gmail&apos;s 10,000 character limit
                  </span>
                ) : hasEmbeddedImage ? (
                  <span className="text-amber-400 font-medium">
                    Warning: embedded image may be stripped by some clients
                  </span>
                ) : null}
              </div>

              <div
                className={`p-6 sm:p-8 transition-colors min-h-[320px] ${
                  previewTheme === 'light'
                    ? 'bg-white text-slate-800'
                    : 'bg-slate-950 text-slate-200'
                }`}
              >
                <div
                  className={`text-xs pb-4 mb-5 border-b space-y-1 ${
                    previewTheme === 'light'
                      ? 'border-slate-200 text-slate-500'
                      : 'border-slate-800 text-slate-400'
                  }`}
                >
                  <div>
                    <span className="font-semibold">To:</span> recipient@example.com
                  </div>
                  <div>
                    <span className="font-semibold">Subject:</span> Project Update &amp; Handover
                  </div>
                </div>

                <p
                  className={`text-sm mb-6 ${
                    previewTheme === 'light' ? 'text-slate-700' : 'text-slate-300'
                  }`}
                >
                  Hi team,
                  <br />
                  <br />
                  Please find the updated details attached. Let me know if you need anything else.
                  <br />
                  <br />
                  Kind regards,
                </p>

                {/* Compiled Signature Table Output — rendered in an isolated
                    document so app styles cannot distort the result */}
                <iframe
                  ref={previewFrameRef}
                  title="Email signature preview"
                  srcDoc={previewDoc}
                  sandbox="allow-popups allow-popups-to-escape-sandbox allow-scripts"
                  scrolling="no"
                  className="w-full border-0"
                  style={{ height: previewHeight }}
                />
              </div>
            </div>
          ) : (
            <div
              id="panel-html"
              role="tabpanel"
              aria-labelledby="tab-html"
              className="bg-slate-900 border border-slate-800 rounded-2xl p-4"
            >
              <pre className="text-xs font-mono text-cyan-300 overflow-x-auto whitespace-pre-wrap break-all max-h-[380px] leading-relaxed">
                {compiledHtml}
              </pre>
            </div>
          )}

          {/* Primary Export Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              onClick={handleCopyRichText}
              title="Best for everyday use: copies the visual signature so you can paste (Ctrl+V / Cmd+V) straight into Gmail, Outlook, or Apple Mail"
              className="py-3 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm shadow-lg shadow-cyan-500/15 transition-all cursor-pointer"
            >
              Copy Rendered Signature
            </button>
            <button
              onClick={handleCopyRawHtml}
              title="Copies raw HTML table code for IT admins configuring Exchange / Microsoft 365 rules or Thunderbird"
              className="py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-sm transition-all cursor-pointer"
            >
              Copy Raw Table HTML
            </button>
            <button
              onClick={handleDownloadHtml}
              title="Saves a standalone .html backup file to your computer"
              className="py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-sm transition-all cursor-pointer"
            >
              Download .html File
            </button>
          </div>

          {/* Client Installation Instructions */}
          <div className="bg-slate-900/50 border border-slate-800/80 rounded-xl p-4 text-xs text-slate-400 space-y-1.5">
            <p className="font-semibold text-slate-200">Quick Client Setup:</p>
            <p>
              <strong className="text-slate-300">Gmail / Outlook Web / Apple Mail:</strong> Click{' '}
              <span className="text-cyan-400">Copy Rendered Signature</span>, open your mail client&apos;s
              Signature settings box, and press <kbd className="px-1.5 py-0.5 bg-slate-800 rounded">Ctrl+V</kbd>.
            </p>
            <p>
              <strong className="text-slate-300">Exchange / M365 Transport Rules:</strong> Click{' '}
              <span className="text-cyan-400">Copy Raw Table HTML</span> and paste directly into the
              HTML disclaimer rule action.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}

/**
 * Arrow, Home and End navigation for tablists (WAI-ARIA tabs pattern).
 * Moves focus to the new tab and activates it.
 */
function handleTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (current === -1) return;
  const last = tabs.length - 1;
  let target: number;
  switch (e.key) {
    case 'ArrowRight':
      target = current === last ? 0 : current + 1;
      break;
    case 'ArrowLeft':
      target = current === 0 ? last : current - 1;
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = last;
      break;
    default:
      return;
  }
  e.preventDefault();
  tabs[target].focus();
  tabs[target].click();
}

/**
 * Accessible hover/focus/tap "?" info badge that displays a plain-English tooltip
 * so everyday users immediately understand what each setting does. The tooltip is
 * linked to the button and (via `id`) to its field, dismissable with Escape, and
 * nudged sideways so it never overflows the viewport.
 */
function InfoTooltip({
  text,
  label,
  id,
  placement = 'top',
}: {
  text: string;
  label?: string;
  id?: string;
  placement?: 'top' | 'bottom';
}) {
  const generatedId = useId();
  const tipId = id ?? generatedId;
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);
  const [side, setSide] = useState<'top' | 'bottom'>(placement);
  const [open, setOpen] = useState(false);

  // Flips the popover to the other side of its "?" when the preferred side has no room, so a tip
  // near the top or bottom of the screen is not cut off, then nudges it back inside the left/right edges.
  const align = () => {
    const wrap = wrapRef.current;
    const tip = tipRef.current;
    if (!wrap || !tip) return;
    const rect = wrap.getBoundingClientRect();
    const gap = 8;
    const tipH = tip.offsetHeight;
    const fitsAbove = rect.top - tipH - gap >= 0;
    const fitsBelow = rect.bottom + tipH + gap <= window.innerHeight;
    if (placement === 'top') setSide(fitsAbove || !fitsBelow ? 'top' : 'bottom');
    else setSide(fitsBelow || !fitsAbove ? 'bottom' : 'top');
    const center = rect.left + rect.width / 2;
    const half = tip.offsetWidth / 2;
    const margin = 8;
    if (center - half < margin) setShift(margin - (center - half));
    else if (center + half > window.innerWidth - margin)
      setShift(window.innerWidth - margin - (center + half));
    else setShift(0);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span
      ref={wrapRef}
      className="relative inline-flex items-center group"
      onMouseEnter={align}
      onFocus={align}
    >
      <button
        type="button"
        aria-label={label ? `More information about ${label}` : 'More information'}
        aria-describedby={tipId}
        aria-expanded={open}
        onClick={() => {
          align();
          setOpen((o) => !o);
        }}
        className="w-4 h-4 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-300 hover:text-cyan-300 hover:border-cyan-500/60 focus:outline-none focus:border-cyan-400 flex items-center justify-center cursor-help leading-none"
      >
        ?
      </button>
      <span
        id={tipId}
        ref={tipRef}
        role="tooltip"
        style={{ transform: `translateX(calc(-50% + ${shift}px))` }}
        className={`pointer-events-none ${
          open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        } transition-opacity duration-150 absolute left-1/2 w-60 max-w-[calc(100vw-2rem)] p-2.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] font-normal normal-case leading-snug text-slate-200 shadow-2xl z-40 text-left ${
          side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
        }`}
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Reusable text input field styled for the dark-slate editor panel with an optional tooltip badge.
 */
function InputField({
  label,
  tooltip,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  tooltip?: string;
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}) {
  const id = useId();
  const tipId = useId();
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1">
        <label htmlFor={id} className="text-xs font-medium text-slate-300">
          {label}
        </label>
        {tooltip && <InfoTooltip text={tooltip} label={label} id={tipId} />}
      </div>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-describedby={tooltip ? tipId : undefined}
        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
      />
    </div>
  );
}

/**
 * Reusable HTML5 color picker input for accent, primary text, and muted text hex values.
 */
function ColorField({
  label,
  tooltip,
  value,
  onChange,
}: {
  label: string;
  tooltip?: string;
  value: string;
  onChange: (val: string) => void;
}) {
  const id = useId();
  const tipId = useId();
  return (
    <div>
      <div className="flex items-center gap-1 mb-1">
        <label htmlFor={id} className="text-[11px] font-medium text-slate-300">
          {label}
        </label>
        {tooltip && <InfoTooltip text={tooltip} label={label} id={tipId} />}
      </div>
      <input
        id={id}
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={tooltip ? tipId : undefined}
        className="w-full h-8 bg-slate-950 border border-slate-800 rounded-lg cursor-pointer p-0.5"
      />
    </div>
  );
}

export default App;
