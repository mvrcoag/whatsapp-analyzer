import { useDeferredValue, useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, Download, ExternalLink, KeyRound, LogOut, PanelLeftClose, PanelLeftOpen, Pencil, RefreshCcw, Search, Settings, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { PRODUCT_NAME } from "@whatsapp-analyzer/core/constants";
import {
  getConversation,
  getCandidatesPage,
  getMessage,
  getMessagesPage,
  cancelAnalysis,
  discardImport,
  deleteConversation,
  downloadInsightsPdf,
  getMediaObjectUrl,
  importConversation,
  listPendingImports,
  listProviderConfigurations,
  saveProviderConfiguration,
  deleteProviderConfiguration,
  refreshImportPreview,
  ANALYSIS_MODEL_OPTIONS,
  listConversations,
  previewConversation,
  requestAnalysis,
  renameConversation,
  saveCorrection,
  type Conversation,
  type ConversationDetail,
  type AnalysisLanguage,
  type ImportPreview,
  type Insight,
  type InsightCandidate,
  type Message,
  type CandidateFilters,
  type MessageFilters,
  type AiProvider,
  type ProviderConfiguration,
} from "./api.js";
import { createInitials, formatConversationRange } from "./presentation.js";
import { Button } from "./components/ui/button.js";
import { Card, CardContent } from "./components/ui/card.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs.js";
import { Input } from "./components/ui/input.js";
import { Textarea } from "./components/ui/textarea.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select.js";
import { Toaster } from "./components/ui/sonner.js";
import { ConfirmationDialog } from "./components/confirmation-dialog.js";
import { authClient } from "./auth-client.js";
import { applySelectedModelPricing } from "./pricing.js";

const CATEGORY_LABELS: Record<string, string> = {
  "relationship-overview": "Relationship",
  "important-facts": "Remember",
  "topics-and-interests": "Topics & interests",
  "commitments-and-plans": "Plans",
  "communication-patterns": "Patterns",
  "relationship-evolution": "Evolution",
};
const ALL_FILTER_VALUE = "all";

export function App() {
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  if (session.isPending) return <AuthenticationLoading />;
  if (!session.data) return <LoginScreen />;
  return <Dashboard onLogout={async () => {
    await authClient.signOut();
    queryClient.clear();
  }} />;
}

function Dashboard({ onLogout }: { onLogout(): Promise<void> }) {
  const queryClient = useQueryClient();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [analysisLanguage, setAnalysisLanguage] = useState<AnalysisLanguage>("en");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [pendingImport, setPendingImport] = useState<ImportPreview | null>(null);
  const [showProviderSettings, setShowProviderSettings] = useState(false);
  const conversations = useQuery({ queryKey: ["conversations"], queryFn: listConversations, refetchInterval: 5_000 });
  const pendingImports = useQuery({ queryKey: ["pending-imports"], queryFn: listPendingImports });
  const providerConfigurations = useQuery({ queryKey: ["provider-configurations"], queryFn: listProviderConfigurations });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeId = selectedId;
  const detail = useQuery({
    queryKey: ["conversation", activeId],
    queryFn: () => getConversation(activeId!),
    enabled: Boolean(activeId),
    refetchInterval: (query) => ["completed", "cancelled", "failed"].includes(query.state.data?.conversation.analysisStatus ?? "") ? false : 4_000,
  });
  const preview = useMutation({
    mutationFn: previewConversation,
    onSuccess: (result) => {
      setUploadProgress(null);
      setPendingImport(result);
      void queryClient.invalidateQueries({ queryKey: ["pending-imports"] });
    },
    onError: () => setUploadProgress(null),
  });
  const upload = useMutation({
    mutationFn: importConversation,
    onSuccess: async (result) => {
      setPendingImport(null);
      if (result.importedMessages === 0) {
        toast.info("No new messages found", { description: `${result.duplicateMessages.toLocaleString()} duplicate messages were already imported.` });
      } else {
        toast.success("Conversation imported", { description: `${result.importedMessages.toLocaleString()} new messages added${result.duplicateMessages ? `, ${result.duplicateMessages.toLocaleString()} duplicates skipped` : ""}.` });
      }
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({ queryKey: ["pending-imports"] });
    },
    onError: (error) => toast.error("Import failed", { description: errorText(error) }),
  });

  return <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
    <aside className="sidebar">
      <div className="sidebar-top"><Brand /><Button size="icon" variant="ghost" onClick={() => setSidebarCollapsed((value) => !value)} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}>{sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</Button></div>
      <ImportControls
        language={analysisLanguage}
        pending={preview.isPending || upload.isPending}
        uploadProgress={uploadProgress}
        onLanguageChange={setAnalysisLanguage}
        onFile={(file) => {
          setUploadProgress(0);
          preview.mutate({ file, language: analysisLanguage, onProgress: (percentage) => setUploadProgress(percentage >= 100 ? null : percentage) });
        }}
      />
      {(preview.error || upload.error) && <p className="error-note">{errorText(preview.error ?? upload.error)}</p>}
      <div className="sidebar-heading"><span>Conversations</span><span>{conversations.data?.length ?? 0}</span></div>
      <nav className="conversation-list">
        {conversations.data?.map((conversation) => <ConversationButton
          key={conversation._id}
          conversation={conversation}
          selected={conversation._id === activeId}
          onClick={() => setSelectedId(conversation._id)}
        />)}
      </nav>
      {(pendingImports.data?.length ?? 0) > 0 && <><div className="sidebar-heading"><span>Pending imports</span><span>{pendingImports.data?.length}</span></div><nav className="conversation-list">{pendingImports.data?.map((item) => <Button key={item.uploadId} variant="ghost" className="conversation-button" onClick={() => setPendingImport(item)}><span className="avatar"><Upload size={14} /></span><span className="conversation-copy"><strong>{item.fileName}</strong><small>{item.metrics.importableMessages.toLocaleString()} messages · review</small></span></Button>)}</nav></>}
      <div className="sidebar-footer"><Button size="sm" variant="ghost" onClick={() => setShowProviderSettings(true)}><Settings size={14} /><span>AI providers</span></Button><p className="privacy-note"><span className="privacy-dot" /> Private local workspace</p><Button size="sm" variant="ghost" onClick={onLogout}><LogOut size={14} /><span>Lock app</span></Button></div>
    </aside>
    <main className="workspace">
      {!activeId && <EmptyState />}
      {detail.data && <ConversationWorkspace
        detail={detail.data}
        onRefresh={() => {
          void queryClient.invalidateQueries({ queryKey: ["conversation", activeId] });
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        }}
        onDeleted={async () => {
          setSelectedId(null);
          queryClient.removeQueries({ queryKey: ["conversation", activeId] });
          await queryClient.invalidateQueries({ queryKey: ["conversations"] });
        }}
      />}
    </main>
    {pendingImport && <ImportPreviewDialog
      preview={pendingImport}
      configurations={providerConfigurations.data ?? []}
      importing={upload.isPending}
      onClose={() => setPendingImport(null)}
      onDiscard={async () => { await discardImport(pendingImport.uploadId); setPendingImport(null); await queryClient.invalidateQueries({ queryKey: ["pending-imports"] }); }}
      onConfigure={() => setShowProviderSettings(true)}
      onImport={(request) => upload.mutate(request)}
    />}
    <ProviderSettingsDialog open={showProviderSettings} configurations={providerConfigurations.data ?? []} onOpenChange={setShowProviderSettings} onChanged={() => queryClient.invalidateQueries({ queryKey: ["provider-configurations"] })} />
    <Toaster />
  </div>;
}

export function Brand() {
  return <div className="brand"><div className="brand-mark">W</div><div className="brand-copy"><strong>{PRODUCT_NAME}</strong><span>Private relationship intelligence</span></div></div>;
}

function LoginScreen() {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const login = useMutation({ mutationFn: async () => {
    const result = mode === "sign-up"
      ? await authClient.signUp.email({ name, email, password })
      : await authClient.signIn.email({ email, password, rememberMe: true });
    if (result.error) throw new Error(result.error.message);
  } });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (email.trim() && password && (mode === "sign-in" || name.trim())) login.mutate();
  }
  const signingUp = mode === "sign-up";
  return <main className="login-layout"><Card className="login-card"><CardContent><div className="login-mark"><KeyRound size={22} /></div><p className="eyebrow">Private workspace</p><h1>{signingUp ? "Create your workspace." : "Sign in to your conversations."}</h1><p className="login-copy">Your conversations, imports, provider keys, and analyses are isolated to your account.</p><form onSubmit={submit}>{signingUp && <label><span>Name</span><Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" autoFocus /></label>}<label><span>Email</span><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" autoFocus={!signingUp} /></label><label><span>Password</span><Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={signingUp ? "new-password" : "current-password"} minLength={8} /></label>{login.error && <p className="error-note">{login.error instanceof Error ? login.error.message : "Authentication failed."}</p>}<Button type="submit" disabled={!email.trim() || !password || (signingUp && !name.trim()) || login.isPending}>{login.isPending ? signingUp ? "Creating account…" : "Signing in…" : signingUp ? "Create account" : "Sign in"}</Button><Button type="button" variant="ghost" onClick={() => { setMode(signingUp ? "sign-in" : "sign-up"); login.reset(); }}>{signingUp ? "Already have an account? Sign in" : "Need an account? Sign up"}</Button></form></CardContent></Card></main>;
}

function AuthenticationLoading() {
  return <main className="login-layout"><div className="processing-state"><div className="pulse-ring" /><p>Checking workspace access…</p></div></main>;
}

function ImportControls({ language, pending, uploadProgress, onLanguageChange, onFile }: {
  language: AnalysisLanguage;
  pending: boolean;
  uploadProgress: number | null;
  onLanguageChange(language: AnalysisLanguage): void;
  onFile(file: File): void;
}) {
  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) onFile(file);
    event.target.value = "";
  }
  return <div className="import-controls"><label><span>Insight language</span><Select value={language} onValueChange={(value) => onLanguageChange(value as AnalysisLanguage)} disabled={pending}><SelectTrigger aria-label="Insight language"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="en">English</SelectItem><SelectItem value="es">Español</SelectItem></SelectContent></Select></label><Button asChild variant="outline" className="upload-button">
    <label><Upload size={15} /><span>{uploadProgress !== null ? `Uploading ${uploadProgress}%` : pending ? "Scanning export…" : "Choose conversation"}</span><input type="file" accept=".zip,application/zip" disabled={pending} onChange={chooseFile} /></label>
  </Button></div>;
}

function ImportPreviewDialog({ preview: initialPreview, configurations, importing, onClose, onDiscard, onConfigure, onImport }: {
  preview: ImportPreview;
  configurations: ProviderConfiguration[];
  importing: boolean;
  onClose(): void;
  onDiscard(): Promise<void>;
  onConfigure(): void;
  onImport(request: Parameters<typeof importConversation>[0]): void;
}) {
  const [preview, setPreview] = useState(initialPreview);
  const [dateFrom, setDateFrom] = useState(toDateInput(initialPreview.availableDateRange.from));
  const [dateTo, setDateTo] = useState(toDateInput(initialPreview.availableDateRange.to));
  const configuredProviders = configurations.map((item) => item.provider);
  const [provider, setProvider] = useState<AiProvider>(configuredProviders[0] ?? "openai");
  const providerModels = ANALYSIS_MODEL_OPTIONS.filter((item) => item.provider === provider);
  const [model, setModel] = useState<string>(providerModels[0]?.model ?? "gpt-5.4-mini");
  const estimate = useMutation({ mutationFn: () => refreshImportPreview(preview.uploadId, startOfDay(dateFrom), endOfDay(dateTo), provider, model), onSuccess: setPreview });
  useEffect(() => {
    const firstModel = ANALYSIS_MODEL_OPTIONS.find((item) => item.provider === provider)?.model;
    if (firstModel && !ANALYSIS_MODEL_OPTIONS.some((item) => item.provider === provider && item.model === model)) setModel(firstModel);
  }, [provider, model]);
  useEffect(() => setPreview((current) => applySelectedModelPricing(current, model)), [model]);
  const providerConfigured = configuredProviders.includes(provider);
  return <Dialog open onOpenChange={(open) => { if (!open && !importing) onClose(); }}><DialogContent className="preview-dialog"><DialogHeader><p className="eyebrow">Ready to import</p><DialogTitle>Review conversation</DialogTitle><DialogDescription>{preview.fileName}</DialogDescription></DialogHeader><div className="preview-metrics"><Metric label="Importable messages" value={preview.metrics.importableMessages} /><Metric label="Voice notes" value={preview.metrics.voiceNotes} /><Metric label="Audio duration" value={formatDuration(preview.metrics.audioDurationSeconds)} /><Metric label="Ignored media" value={preview.metrics.ignoredMedia} /></div><div className="filter-grid"><label><span>From</span><Input type="date" value={dateFrom} min={toDateInput(preview.availableDateRange.from)} max={dateTo} onChange={(event) => setDateFrom(event.target.value)} /></label><label><span>To</span><Input type="date" value={dateTo} min={dateFrom} max={toDateInput(preview.availableDateRange.to)} onChange={(event) => setDateTo(event.target.value)} /></label></div><Button variant="outline" onClick={() => estimate.mutate()} disabled={estimate.isPending}>{estimate.isPending ? "Updating estimate…" : "Update range metrics"}</Button><div className="filter-grid"><label><span>Provider</span><Select value={provider} onValueChange={(value) => setProvider(value as AiProvider)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(["openai", "anthropic", "google"] as AiProvider[]).map((item) => <SelectItem key={item} value={item}>{providerLabel(item)}{configuredProviders.includes(item) ? "" : " · not configured"}</SelectItem>)}</SelectContent></Select></label><label><span>Analysis model</span><Select value={model} onValueChange={setModel}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{providerModels.map((item) => <SelectItem key={item.model} value={item.model}>{item.label}</SelectItem>)}</SelectContent></Select></label></div><div className="preview-cost"><span>Estimated processing cost</span><strong>{formatUsd(preview.estimatedCost.totalUsd)}</strong><small>{formatUsd(preview.estimatedCost.transcriptionUsd)} transcription + {formatUsd(preview.estimatedCost.analysisUsd)} analysis. Actual model pricing may differ.</small></div><p className="preview-note">Insights will be generated in {preview.analysisLanguage === "es" ? "Spanish" : "English"}. Images, videos, documents, and other media are ignored. Voice notes require an OpenAI key for transcription.</p>{!providerConfigured && <Button variant="outline" onClick={onConfigure}><KeyRound size={14} /> Configure {providerLabel(provider)}</Button>}<DialogFooter><Button variant="ghost" className="delete-button" onClick={() => void onDiscard()} disabled={importing}>Discard</Button><Button variant="ghost" onClick={onClose} disabled={importing}>Close</Button><Button onClick={() => onImport({ uploadId: preview.uploadId, language: preview.analysisLanguage, dateFrom: startOfDay(dateFrom), dateTo: endOfDay(dateTo), analysisProvider: provider, analysisModel: model })} disabled={importing || !providerConfigured}>{importing ? "Importing…" : "Import and analyze"}</Button></DialogFooter></DialogContent></Dialog>;
}

function ProviderSettingsDialog({ open, configurations, onOpenChange, onChanged }: {
  open: boolean;
  configurations: ProviderConfiguration[];
  onOpenChange(open: boolean): void;
  onChanged(): Promise<unknown>;
}) {
  const [provider, setProvider] = useState<AiProvider>("openai");
  const [apiKey, setApiKey] = useState("");
  const save = useMutation({ mutationFn: () => saveProviderConfiguration(provider, apiKey), onSuccess: async () => { setApiKey(""); await onChanged(); toast.success(`${providerLabel(provider)} key saved`); } });
  const remove = useMutation({ mutationFn: () => deleteProviderConfiguration(provider), onSuccess: async () => { await onChanged(); toast.success(`${providerLabel(provider)} key removed`); } });
  const current = configurations.find((item) => item.provider === provider);
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>AI provider keys</DialogTitle><DialogDescription>Keys are encrypted before storage and are only decrypted inside workers for your jobs.</DialogDescription></DialogHeader><label><span>Provider</span><Select value={provider} onValueChange={(value) => { setProvider(value as AiProvider); setApiKey(""); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="openai">OpenAI</SelectItem><SelectItem value="anthropic">Anthropic</SelectItem><SelectItem value="google">Google Gemini</SelectItem></SelectContent></Select></label><label><span>API key</span><Input type="password" value={apiKey} placeholder={current ? `Configured: ${current.keyHint}` : "Paste API key"} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" /></label>{save.error && <p className="error-note">{errorText(save.error)}</p>}<DialogFooter>{current && <Button variant="outline" className="delete-button" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove key</Button>}<Button onClick={() => save.mutate()} disabled={apiKey.trim().length < 8 || save.isPending}>{save.isPending ? "Saving…" : "Save key"}</Button></DialogFooter></DialogContent></Dialog>;
}

function providerLabel(provider: AiProvider): string {
  return provider === "openai" ? "OpenAI" : provider === "anthropic" ? "Anthropic" : "Google Gemini";
}

function toDateInput(value?: string): string { return value ? value.slice(0, 10) : ""; }
function startOfDay(value: string): string | undefined { return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : undefined; }
function endOfDay(value: string): string | undefined { return value ? new Date(`${value}T23:59:59.999Z`).toISOString() : undefined; }

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div><strong>{value}</strong><span>{label}</span></div>;
}

function ConversationButton({ conversation, selected, onClick }: { conversation: Conversation; selected: boolean; onClick(): void }) {
  const progress = conversation.processingProgress;
  const percentage = progress?.total ? Math.round(progress.completed / progress.total * 100) : null;
  return <Button variant="ghost" className={`conversation-button ${selected ? "selected" : ""}`} onClick={onClick}>
    <span className="avatar">{createInitials(conversation.title)}</span>
    <span className="conversation-copy"><strong>{conversation.title}</strong><small>{conversation.messageCount.toLocaleString()} messages{["pending", "processing"].includes(conversation.analysisStatus) && percentage !== null ? ` · ${percentage}%` : ""}</small></span>
    <StatusDot status={conversation.analysisStatus === "cancelled" ? "completed" : conversation.analysisStatus} />
  </Button>;
}

function ConversationWorkspace({ detail, onRefresh, onDeleted }: {
  detail: Awaited<ReturnType<typeof getConversation>>;
  onRefresh(): void;
  onDeleted(): Promise<void>;
}) {
  const [tab, setTab] = useState("insights");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingAnalysis, setConfirmingAnalysis] = useState(false);
  const [confirmingCancellation, setConfirmingCancellation] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(detail.conversation.title);
  const [evidenceMessage, setEvidenceMessage] = useState<Message | null>(null);
  const [loadingEvidence, setLoadingEvidence] = useState(false);
  const analyze = useMutation({ mutationFn: () => requestAnalysis(detail.conversation._id), onSuccess: () => { setConfirmingAnalysis(false); onRefresh(); } });
  const cancel = useMutation({ mutationFn: () => cancelAnalysis(detail.conversation._id), onSuccess: () => { setConfirmingCancellation(false); onRefresh(); } });
  const remove = useMutation({ mutationFn: () => deleteConversation(detail.conversation._id), onSuccess: onDeleted });
  const pdf = useMutation({
    mutationFn: () => downloadInsightsPdf(detail.conversation._id, detail.conversation.title),
    onError: (error) => toast.error("PDF export failed", { description: errorText(error) }),
  });
  const rename = useMutation({
    mutationFn: () => renameConversation(detail.conversation._id, renameDraft),
    onSuccess: () => { setRenaming(false); onRefresh(); },
    onError: (error) => toast.error("Rename failed", { description: errorText(error) }),
  });
  async function openEvidenceMessage(messageId: string) {
    setLoadingEvidence(true);
    try { setEvidenceMessage(await getMessage(messageId)); }
    finally { setLoadingEvidence(false); }
  }
  return <>
    <header className="conversation-header">
      <div><p className="eyebrow">Conversation with</p><h1>{detail.conversation.title}</h1><p className="metadata">{formatConversationRange(detail.conversation)} · {detail.conversation.messageCount.toLocaleString()} messages</p></div>
      <div className="header-actions"><CostSummary cost={detail.cost} />{detail.analysis && <Button variant="outline" onClick={() => pdf.mutate()} disabled={pdf.isPending}><Download size={14} /> {pdf.isPending ? "Exporting…" : "Export PDF"}</Button>}{["pending", "processing"].includes(detail.conversation.analysisStatus) ? <Button variant="outline" className="delete-button" onClick={() => setConfirmingCancellation(true)}>Cancel analysis</Button> : <Button variant="outline" onClick={() => setConfirmingAnalysis(true)}><RefreshCcw size={14} /> {detail.analysis ? "Reanalyze" : "Analyze"}</Button>}<Button size="icon" variant="outline" onClick={() => { setRenameDraft(detail.conversation.title); setRenaming(true); }} aria-label="Rename conversation"><Pencil size={15} /></Button><Button size="icon" variant="outline" className="delete-button" onClick={() => setConfirmingDelete(true)} aria-label="Delete conversation"><Trash2 size={15} /></Button></div>
    </header>
    {["pending", "processing", "failed"].includes(detail.conversation.analysisStatus) && <ProcessingBanner conversation={detail.conversation} />}
    <Tabs value={tab} onValueChange={setTab}><TabsList><TabsTrigger value="insights">Insights</TabsTrigger><TabsTrigger value="candidates">Candidates</TabsTrigger><TabsTrigger value="messages">Messages</TabsTrigger></TabsList>
      <TabsContent value="insights"><InsightsView detail={detail} onRefresh={onRefresh} onOpenEvidence={openEvidenceMessage} /></TabsContent>
      <TabsContent value="candidates"><CandidatesView conversation={detail.conversation} onOpenEvidence={openEvidenceMessage} /></TabsContent>
      <TabsContent value="messages"><MessagesView conversation={detail.conversation} /></TabsContent>
    </Tabs>
    {confirmingDelete && <DeleteConversationDialog
      title={detail.conversation.title}
      deleting={remove.isPending}
      onCancel={() => setConfirmingDelete(false)}
      onConfirm={() => remove.mutate()}
    />}
    <RenameConversationDialog open={renaming} title={renameDraft} saving={rename.isPending} onTitleChange={setRenameDraft} onOpenChange={setRenaming} onSave={() => rename.mutate()} />
    <ConfirmAnalysisDialog open={confirmingAnalysis} reanalysis={Boolean(detail.analysis)} pending={analyze.isPending} onOpenChange={setConfirmingAnalysis} onConfirm={() => analyze.mutate()} />
    <CancelAnalysisDialog open={confirmingCancellation} pending={cancel.isPending} onOpenChange={setConfirmingCancellation} onConfirm={() => cancel.mutate()} />
    <EvidenceMessageDialog message={evidenceMessage} loading={loadingEvidence} onOpenChange={(open) => { if (!open) setEvidenceMessage(null); }} />
  </>;
}

function ConfirmAnalysisDialog({ open, reanalysis, pending, onOpenChange, onConfirm }: { open: boolean; reanalysis: boolean; pending: boolean; onOpenChange(open: boolean): void; onConfirm(): void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>{reanalysis ? "Reanalyze this conversation?" : "Analyze this conversation?"}</DialogTitle><DialogDescription>{reanalysis ? "This starts a new paid analysis run. Existing completed insights remain available until the new run finishes." : "This starts analysis using the conversation's current configuration."}</DialogDescription></DialogHeader><DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button><Button onClick={onConfirm} disabled={pending}>{pending ? "Starting…" : reanalysis ? "Start reanalysis" : "Start analysis"}</Button></DialogFooter></DialogContent></Dialog>;
}

function CancelAnalysisDialog({ open, pending, onOpenChange, onConfirm }: { open: boolean; pending: boolean; onOpenChange(open: boolean): void; onConfirm(): void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>Cancel analysis?</DialogTitle><DialogDescription>Queued work will be removed. A provider request already in flight may finish, but its result will not replace your completed insights.</DialogDescription></DialogHeader><DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Keep running</Button><Button className="danger-button" onClick={onConfirm} disabled={pending}>{pending ? "Cancelling…" : "Cancel analysis"}</Button></DialogFooter></DialogContent></Dialog>;
}

function ProcessingBanner({ conversation }: { conversation: Conversation }) {
  const progress = conversation.processingProgress;
  const percentage = progress?.total ? Math.round(progress.completed / progress.total * 100) : 0;
  return <div className={`processing-banner ${conversation.analysisStatus}`}><div><span className="pulse-ring" /><div><strong>{progress?.detail ?? "Processing conversation"}</strong><small>{progress?.stage ?? conversation.analysisStatus}</small></div></div>{progress && progress.total > 0 && <div className="banner-progress"><span>{percentage}%</span><progress value={progress.completed} max={progress.total} /></div>}</div>;
}

function DeleteConversationDialog({ title, deleting, onCancel, onConfirm }: {
  title: string;
  deleting: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  return <Dialog open onOpenChange={(open) => { if (!open && !deleting) onCancel(); }}><DialogContent><DialogHeader><p className="eyebrow">Permanent deletion</p><DialogTitle>Delete this conversation?</DialogTitle><DialogDescription>This removes {title}, its messages, retained audio, transcripts, analyses, candidates, and corrections. This cannot be undone.</DialogDescription></DialogHeader><DialogFooter><Button variant="ghost" onClick={onCancel} disabled={deleting}>Cancel</Button><Button className="danger-button" onClick={onConfirm} disabled={deleting}>{deleting ? "Deleting…" : "Delete permanently"}</Button></DialogFooter></DialogContent></Dialog>;
}

function RenameConversationDialog({ open, title, saving, onTitleChange, onOpenChange, onSave }: {
  open: boolean;
  title: string;
  saving: boolean;
  onTitleChange(value: string): void;
  onOpenChange(open: boolean): void;
  onSave(): void;
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent><DialogHeader><DialogTitle>Rename conversation</DialogTitle><DialogDescription>Choose the name shown in the sidebar and reports.</DialogDescription></DialogHeader><Input value={title} onChange={(event) => onTitleChange(event.target.value)} aria-label="Conversation name" maxLength={120} /><DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button><Button onClick={onSave} disabled={saving || !title.trim()}>{saving ? "Saving…" : "Save name"}</Button></DialogFooter></DialogContent></Dialog>;
}

function EvidenceMessageDialog({ message, loading, onOpenChange }: {
  message: Message | null;
  loading: boolean;
  onOpenChange(open: boolean): void;
}) {
  return <Dialog open={Boolean(message) || loading} onOpenChange={onOpenChange}><DialogContent className="evidence-dialog"><DialogHeader><DialogTitle>{loading ? "Loading source message…" : message?.senderName ?? "System message"}</DialogTitle>{message && <DialogDescription>{new Date(message.sentAt).toLocaleString()} · {message.kind}</DialogDescription>}</DialogHeader>{message && <article className={`message ${message.kind}`}><div className="message-meta"><strong>{message.senderName ?? "System"}</strong><time>{new Date(message.sentAt).toLocaleString()}</time></div>{message.text && <p>{message.text}</p>}{message.kind === "audio" && <><AuthenticatedAudio messageId={message._id} preload="metadata" />{message.transcript?.text ? <p className="transcript">“{message.transcript.text}”</p> : <span className="processing-label">{message.transcriptionStatus ?? "No transcript"}</span>}</>}</article>}</DialogContent></Dialog>;
}

export function InsightsView({ detail, onRefresh, onOpenEvidence }: {
  detail: Awaited<ReturnType<typeof getConversation>>;
  onRefresh(): void;
  onOpenEvidence(messageId: string): void;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL_FILTER_VALUE);
  const [subjectName, setSubjectName] = useState(ALL_FILTER_VALUE);
  const [minimumConfidence, setMinimumConfidence] = useState(ALL_FILTER_VALUE);
  if (!detail.analysis) return detail.conversation.analysisStatus === "cancelled" ? <AnalysisReadyState /> : <ProcessingState conversation={detail.conversation} />;
  const subjects = [...new Set(detail.analysis.insights.flatMap((insight) => insight.subjectName ? [insight.subjectName] : []))].sort();
  const filteredInsights = detail.analysis.insights.filter((insight) => {
    const searchable = [insight.title, insight.summary, insight.category, insight.subjectName, ...insight.evidence.map((item) => item.excerpt)].filter(Boolean).join(" ").toLowerCase();
    return (!search.trim() || searchable.includes(search.trim().toLowerCase()))
      && (category === ALL_FILTER_VALUE || insight.category === category)
      && (subjectName === ALL_FILTER_VALUE || insight.subjectName === subjectName)
      && (minimumConfidence === ALL_FILTER_VALUE || insight.confidence >= Number(minimumConfidence));
  });
  return <section className="insights-layout">
    <Card className="overview-card"><CardContent><p className="eyebrow">At a glance</p><h2>Your relationship, distilled</h2><p>{detail.analysis.overview}</p><small className="confidence-note">Confidence is the model's self-assessed certainty based on the cited messages. It is not a calibrated probability or relationship score.</small></CardContent></Card>
    <FilterBar search={search} onSearchChange={setSearch} searchPlaceholder="Search insights and evidence"><FilterSelect value={category} onValueChange={setCategory} label="Category" options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))} /><FilterSelect value={subjectName} onValueChange={setSubjectName} label="Subject" options={subjects.map((value) => ({ value, label: value }))} /><FilterSelect value={minimumConfidence} onValueChange={setMinimumConfidence} label="Confidence" options={[{ value: "0.6", label: "60%+" }, { value: "0.8", label: "80%+" }]} /></FilterBar>
    {filteredInsights.length === 0 && <p className="filtered-empty">No insights match these filters.</p>}
    <div className="insight-grid">{filteredInsights.map((insight) => {
      const correction = detail.corrections.find((item) => item.insightId === insight._id);
      return <InsightCard key={insight._id} insight={insight} analysisId={detail.analysis!._id} {...(correction ? { correction } : {})} onRefresh={onRefresh} onOpenEvidence={onOpenEvidence} />;
    })}</div>
  </section>;
}

export function CandidatesView({ conversation, onOpenEvidence }: {
  conversation: Conversation;
  onOpenEvidence(messageId: string): void;
}) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [category, setCategory] = useState(ALL_FILTER_VALUE);
  const [subjectName, setSubjectName] = useState(ALL_FILTER_VALUE);
  const [minimumConfidence, setMinimumConfidence] = useState(ALL_FILTER_VALUE);
  const filters: CandidateFilters = {
    search: deferredSearch,
    category: category === ALL_FILTER_VALUE ? "" : category,
    subjectName: subjectName === ALL_FILTER_VALUE ? "" : subjectName,
    minimumConfidence: minimumConfidence === ALL_FILTER_VALUE ? "" : minimumConfidence,
  };
  const candidates = useInfiniteQuery({
    queryKey: ["candidates", conversation._id, conversation.analysisRevision, filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getCandidatesPage(conversation._id, pageParam, filters),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: ["completed", "cancelled", "failed"].includes(conversation.analysisStatus) ? false : 4_000,
  });
  const items = candidates.data?.pages.flatMap((page) => page.items) ?? [];
  return <section className="candidate-layout"><div className="candidate-heading"><div><p className="eyebrow">Exploration</p><h2>Extracted candidates</h2><p>Atomic observations are retained before final curation. Similar candidates may appear more than once when wording differs.</p></div><strong>{items.length} loaded</strong></div><FilterBar search={search} onSearchChange={setSearch} searchPlaceholder="Search candidates and evidence"><FilterSelect value={category} onValueChange={setCategory} label="Category" options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))} /><FilterSelect value={subjectName} onValueChange={setSubjectName} label="Subject" options={conversation.participants.map((value) => ({ value, label: value }))} /><FilterSelect value={minimumConfidence} onValueChange={setMinimumConfidence} label="Confidence" options={[{ value: "0.6", label: "60%+" }, { value: "0.8", label: "80%+" }]} /></FilterBar>{items.length === 0 && <Card><CardContent><p className="candidate-empty">No candidates match yet. Candidates appear as each analysis batch completes.</p></CardContent></Card>}<div className="candidate-list">{items.map((candidate) => <CandidateCard key={candidate._id} candidate={candidate} onOpenEvidence={onOpenEvidence} />)}</div>{candidates.hasNextPage && <Button variant="outline" onClick={() => candidates.fetchNextPage()} disabled={candidates.isFetchingNextPage}>{candidates.isFetchingNextPage ? "Loading…" : "Load next 50 candidates"}</Button>}</section>;
}

function CandidateCard({ candidate, onOpenEvidence }: { candidate: InsightCandidate; onOpenEvidence(messageId: string): void }) {
  return <Card className="candidate-card"><CardContent><div className="insight-top"><span className="category">{CATEGORY_LABELS[candidate.category] ?? candidate.category}{candidate.subjectName ? ` · ${candidate.subjectName}` : ""}</span><span className="confidence">{Math.round(candidate.confidence * 100)}%</span></div><h3>{candidate.title}</h3><p>{candidate.summary}</p><div className="candidate-meta"><span>Observed {candidate.recurrenceCount} time{candidate.recurrenceCount === 1 ? "" : "s"}</span><span>{candidate.evidence.length} source{candidate.evidence.length === 1 ? "" : "s"}</span></div><details><summary>{candidate.evidence.length} source{candidate.evidence.length === 1 ? "" : "s"}</summary><div className="evidence-list">{candidate.evidence.map((evidence) => <blockquote key={`${evidence.messageId}-${evidence.excerpt}`}>“{evidence.excerpt}”<cite>Source message</cite><Button size="sm" variant="ghost" onClick={() => onOpenEvidence(evidence.messageId)}>Open message <ExternalLink size={12} /></Button></blockquote>)}</div></details></CardContent></Card>;
}

function FilterBar({ search, onSearchChange, searchPlaceholder, children }: {
  search: string;
  onSearchChange(value: string): void;
  searchPlaceholder: string;
  children: ReactNode;
}) {
  return <div className="filter-bar"><label className="filter-search"><Search size={15} /><Input value={search} onChange={(event) => onSearchChange(event.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} /></label>{children}</div>;
}

function FilterSelect({ value, onValueChange, label, options }: {
  value: string;
  onValueChange(value: string): void;
  label: string;
  options: Array<{ value: string; label: string }>;
}) {
  const allLabel = label === "Category" ? "All categories" : `All ${label.toLowerCase()}s`;
  return <Select value={value} onValueChange={onValueChange}><SelectTrigger className="filter-select" aria-label={label}><SelectValue placeholder={label} /></SelectTrigger><SelectContent><SelectItem value={ALL_FILTER_VALUE}>{allLabel}</SelectItem>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>;
}

function InsightCard({ insight, analysisId, correction, onRefresh, onOpenEvidence }: {
  insight: Insight;
  analysisId: string;
  correction?: { decision: string; title?: string; summary?: string };
  onRefresh(): void;
  onOpenEvidence(messageId: string): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(correction?.title ?? insight.title);
  const [draftSummary, setDraftSummary] = useState(correction?.summary ?? insight.summary);
  const [pendingCorrection, setPendingCorrection] = useState<{ decision: string; title?: string; summary?: string } | null>(null);
  const correctionMutation = useMutation({
    mutationFn: (value: { decision: string; title?: string; summary?: string }) => saveCorrection(analysisId, insight._id, value),
    onSuccess: () => { setPendingCorrection(null); setEditing(false); onRefresh(); },
  });
  const correctionAction = pendingCorrection?.decision === "rejected" ? "Reject insight" : pendingCorrection?.decision === "edited" ? "Save edited insight" : "Confirm insight";
  return <><Card className={`insight-card ${correction?.decision === "rejected" ? "rejected" : ""}`}>
    <div className="insight-top"><span className="category">{CATEGORY_LABELS[insight.category] ?? insight.category}</span><span className="confidence" title="Model confidence based on the cited evidence">{confidenceLabel(insight.confidence)} · {Math.round(insight.confidence * 100)}%</span></div>
    {editing ? <div className="insight-editor"><Input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} aria-label="Insight title" /><Textarea value={draftSummary} onChange={(event) => setDraftSummary(event.target.value)} aria-label="Insight summary" /></div> : <><h3>{correction?.title ?? insight.title}</h3><p>{correction?.summary ?? insight.summary}</p></>}
    <details><summary>{insight.evidence.length} source{insight.evidence.length === 1 ? "" : "s"}</summary>
      <div className="evidence-list">{insight.evidence.map((evidence) => <blockquote key={`${evidence.messageId}-${evidence.excerpt}`}>“{evidence.excerpt}”<cite>Source message</cite><Button size="sm" variant="ghost" onClick={() => onOpenEvidence(evidence.messageId)}>Open message <ExternalLink size={12} /></Button></blockquote>)}</div>
    </details>
    <div className="card-actions">{editing ? <><Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button><Button size="sm" onClick={() => setPendingCorrection({ decision: "edited", title: draftTitle, summary: draftSummary })}>Save</Button></> : <><span>Is this useful?</span><Button size="icon" variant="ghost" className={correction?.decision === "confirmed" ? "chosen" : ""} onClick={() => setPendingCorrection({ decision: "confirmed" })} aria-label="Confirm insight"><Check size={13} /></Button><Button size="icon" variant="ghost" className={correction?.decision === "rejected" ? "chosen" : ""} onClick={() => setPendingCorrection({ decision: "rejected" })} aria-label="Reject insight"><X size={13} /></Button><Button size="icon" variant="ghost" onClick={() => setEditing(true)} aria-label="Edit insight"><Pencil size={13} /></Button></>}</div>
  </Card><ConfirmationDialog open={Boolean(pendingCorrection)} title={`${correctionAction}?`} description={pendingCorrection?.decision === "rejected" ? "This insight will be marked as not useful and visually de-emphasized." : "This correction will be saved to your account and used as feedback for this analysis."} confirmLabel={correctionAction} pendingLabel="Saving…" pending={correctionMutation.isPending} danger={pendingCorrection?.decision === "rejected"} onOpenChange={(open) => { if (!open) setPendingCorrection(null); }} onConfirm={() => { if (pendingCorrection) correctionMutation.mutate(pendingCorrection); }} /></>;
}

export function MessagesView({ conversation, messageHref }: { conversation: Conversation; messageHref?(messageId: string): string }) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [senderName, setSenderName] = useState(ALL_FILTER_VALUE);
  const [kind, setKind] = useState(ALL_FILTER_VALUE);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const filters: MessageFilters = {
    search: deferredSearch,
    senderName: senderName === ALL_FILTER_VALUE ? "" : senderName,
    kind: kind === ALL_FILTER_VALUE ? "" : kind,
    dateFrom,
    dateTo: dateTo ? `${dateTo}T23:59:59.999` : "",
  };
  const messagesQuery = useInfiniteQuery({
    queryKey: ["messages", conversation._id, filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getMessagesPage(conversation._id, pageParam, filters),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const visibleMessages = useMemo(() => {
    const selected = messagesQuery.data?.pages.flatMap((page) => page.items) ?? [];
    return [...selected].sort((left, right) => Date.parse(left.sentAt) - Date.parse(right.sentAt));
  }, [messagesQuery.data?.pages]);
  return <><div className="message-filter-layout"><FilterBar search={search} onSearchChange={setSearch} searchPlaceholder="Search messages and transcripts"><FilterSelect value={senderName} onValueChange={setSenderName} label="Sender" options={conversation.participants.map((value) => ({ value, label: value }))} /><FilterSelect value={kind} onValueChange={setKind} label="Type" options={[{ value: "text", label: "Text" }, { value: "audio", label: "Voice notes" }, { value: "system", label: "System" }]} /><label className="date-filter"><span>From</span><Input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} /></label><label className="date-filter"><span>To</span><Input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} /></label></FilterBar>{(deferredSearch || senderName !== ALL_FILTER_VALUE || kind !== ALL_FILTER_VALUE || dateFrom || dateTo) && <span className="filter-result-count">{visibleMessages.length} loaded results</span>}</div><section className="timeline">
    {messagesQuery.hasNextPage && <Button variant="outline" onClick={() => messagesQuery.fetchNextPage()} disabled={messagesQuery.isFetchingNextPage}>{messagesQuery.isFetchingNextPage ? "Loading…" : "Load older messages"}</Button>}
    {visibleMessages.map((message) => { const href = messageHref?.(message._id); return <MessageTimelineItem key={message._id} message={message} {...(href ? { href } : {})} />; })}</section></>;
}

function MessageTimelineItem({ message, href }: { message: Message; href?: string }) {
  const content = <article id={`message-${message._id}`} className={`message ${message.kind} ${href && message.kind !== "audio" ? "message-openable" : ""}`}>
    <div className="message-meta"><strong>{message.senderName ?? "System"}</strong><time>{new Date(message.sentAt).toLocaleString()}</time></div>
    {message.text && <p>{message.text}</p>}
    {message.kind === "audio" && <><AuthenticatedAudio messageId={message._id} preload="none" />{message.transcript?.text ? <><p className="transcript">“{message.transcript.text}”</p><span className="message-cost">Estimated transcription cost {formatUsd(message.transcript.estimatedCostUsd ?? 0)}</span></> : <span className="processing-label">{message.transcriptionStatus ?? "No transcript"}</span>}</>}
    {href && message.kind === "audio" && <Button asChild size="sm" variant="ghost"><Link to={href}>Open message <ExternalLink size={12} /></Link></Button>}
  </article>;
  return href && message.kind !== "audio" ? <Link className="message-link" to={href}>{content}</Link> : content;
}

export function AuthenticatedAudio({ messageId, preload }: { messageId: string; preload: "none" | "metadata" }) {
  const [requested, setRequested] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!requested) return;
    let active = true;
    let objectUrl: string | null = null;
    void getMediaObjectUrl(messageId).then((url) => {
      objectUrl = url;
      if (active) setSource(url);
      else URL.revokeObjectURL(url);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [messageId, requested]);
  if (failed) return <span className="error-note">Audio could not be loaded.</span>;
  if (!requested) return <Button size="sm" variant="outline" onClick={() => setRequested(true)}>Load audio</Button>;
  if (!source) return <span className="processing-label">Loading audio…</span>;
  return <audio controls preload={preload} src={source} />;
}

export function ProcessingState({ conversation }: { conversation: Conversation }) {
  const progress = conversation.processingProgress;
  const percentage = progress?.total ? Math.round(progress.completed / progress.total * 100) : 0;
  const heading = conversation.analysisStatus === "failed" ? "Analysis needs attention" : conversation.analysisStatus === "cancelled" ? "Analysis was cancelled" : "Building your relationship map";
  return <div className="processing-state">{!["failed", "cancelled"].includes(conversation.analysisStatus) && <div className="pulse-ring" />}<p className="eyebrow">{progress?.stage ?? conversation.analysisStatus}</p><h2>{heading}</h2><p>{conversation.analysisError ?? progress?.detail ?? "Voice notes are transcribed first. Insights appear automatically when processing finishes."}</p>{progress && progress.total > 0 && <div className="progress-block"><div><span>{percentage}%</span><span>{progress.completed.toLocaleString()} / {progress.total.toLocaleString()}</span></div><progress value={progress.completed} max={progress.total} /></div>}</div>;
}

function AnalysisReadyState() {
  return <div className="empty-state"><span className="empty-symbol">⌁</span><p className="eyebrow">Ready when you are</p><h2>No analysis yet</h2><p>Start analysis from the conversation header when you want to build insights.</p></div>;
}

function EmptyState() {
  return <div className="empty-state"><span className="empty-symbol">⌁</span><p className="eyebrow">A clearer view</p><h1>Find what matters<br />inside the conversation.</h1><p>Import a WhatsApp ZIP export to surface memories, patterns, interests, and plans—with every insight linked to its source.</p></div>;
}

export function StatusDot({ status }: { status: Conversation["analysisStatus"] }) { return <span className={`status-dot ${status}`} title={status} />; }
function errorText(error: unknown) { return error instanceof Error ? error.message : "Import failed"; }

export function CostSummary({ cost }: { cost: ConversationDetail["cost"] }) {
  return <details className="cost-summary"><summary><span>Estimated spend</span><strong>{formatUsd(cost.totalEstimatedUsd)}</strong></summary><div><p><span>Transcription</span><strong>{formatUsd(cost.transcriptionEstimatedUsd)}</strong></p><p><span>Analysis runs</span><strong>{formatUsd(cost.analysisEstimatedUsd)}</strong></p><small>USD estimate using the pricing snapshot stored with each run.</small></div></details>;
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(value);
}

function confidenceLabel(confidence: number): string {
  if (confidence >= 0.8) return "High confidence";
  if (confidence >= 0.6) return "Medium confidence";
  return "Low confidence";
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.round(seconds % 60);
  return `${minutes}m ${remainingSeconds}s`;
}
