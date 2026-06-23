import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Ban, ChevronRight, Download, Eye, FileText, Home, KeyRound, LogOut, Menu, Mic2, Plus, RefreshCcw, RotateCcw, Settings, Trash2, Upload, Users, X } from "lucide-react";
import { Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { PRODUCT_NAME } from "@whatsapp-analyzer/core/constants";
import { toast } from "sonner";
import {
  ANALYSIS_MODEL_OPTIONS,
  cancelAnalysis,
  deleteConversation,
  deleteProviderConfiguration,
  discardImport,
  downloadInsightsPdf,
  getConversation,
  getMessage,
  getPendingImportAudioUrl,
  getPendingImportItem,
  importConversation,
  listConversations,
  listPendingImports,
  listProviderConfigurations,
  previewConversation,
  refreshImportPreview,
  renameConversation,
  requestAnalysis,
  saveProviderConfiguration,
  savePendingImportExclusions,
  type AiProvider,
  type AnalysisLanguage,
  type Conversation,
  type ImportPreview,
  type ImportCostReviewItem,
} from "./api.js";
import { authClient } from "./auth-client.js";
import { applySelectedModelPricing } from "./pricing.js";
import { createInitials, formatConversationRange } from "./presentation.js";
import { AuthenticatedAudio, Brand, CandidatesView, CostSummary, InsightsView, MessagesView, ProcessingState, StatusDot } from "./app.js";
import { Button } from "./components/ui/button.js";
import { ConfirmationDialog } from "./components/confirmation-dialog.js";
import { Card, CardContent } from "./components/ui/card.js";
import { Input } from "./components/ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select.js";
import { Toaster } from "./components/ui/sonner.js";

const TERMINAL_ANALYSIS_STATUSES = ["completed", "cancelled", "failed"];
const PROVIDERS: AiProvider[] = ["openai", "anthropic", "google"];

export function RoutedApp() {
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  if (session.isPending && !session.data) return <LoadingScreen />;
  return <><Routes>
    <Route path="/login" element={session.data ? <Navigate to="/" replace /> : <AuthenticationScreen mode="sign-in" />} />
    <Route path="/signup" element={session.data ? <Navigate to="/" replace /> : <AuthenticationScreen mode="sign-up" />} />
    <Route element={session.data ? <AuthenticatedShell onLogout={async () => { await authClient.signOut(); queryClient.clear(); }} /> : <Navigate to="/login" replace />}>
      <Route index element={<HomeScreen />} />
      <Route path="imports/new" element={<NewImportScreen />} />
      <Route path="imports/:uploadId" element={<ImportReviewScreen />} />
      <Route path="imports/:uploadId/items/:externalId" element={<ImportCostItemScreen />} />
      <Route path="settings" element={<SettingsScreen />} />
      <Route path="settings/providers" element={<ProviderSettingsScreen />} />
      <Route path="conversations/:conversationId" element={<NavigateToConversationInsights />} />
      <Route path="conversations/:conversationId/:section" element={<ConversationScreen />} />
      <Route path="conversations/:conversationId/messages/:messageId" element={<MessageScreen />} />
      <Route path="conversations/:conversationId/manage" element={<ConversationManagementScreen />} />
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes><Toaster /></>;
}

function AuthenticatedShell({ onLogout }: { onLogout(): Promise<void> }) {
  const [desktopNavigationCollapsed, setDesktopNavigationCollapsed] = useState(false);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const location = useLocation();
  return <div className={`native-shell ${desktopNavigationCollapsed ? "navigation-collapsed" : ""}`}>
    <aside className="desktop-navigation">
      <div className="desktop-navigation-header"><Brand /><Button size="icon" variant="ghost" onClick={() => setDesktopNavigationCollapsed((current) => !current)} aria-label="Toggle navigation"><Menu size={18} /></Button></div>
      <DesktopConversationNavigation />
      <nav className="desktop-primary-links"><NavigationLink to="/" icon={<Home />} label="Conversations" currentPath={location.pathname} /><NavigationLink to="/imports/new" icon={<Plus />} label="New import" currentPath={location.pathname} /><NavigationLink to="/settings" icon={<Settings />} label="Settings" currentPath={location.pathname} /></nav>
      <Button variant="ghost" className="logout-button" onClick={() => setConfirmingLogout(true)}><LogOut /> <span>Sign out</span></Button>
    </aside>
    <main className="native-content"><Outlet /></main>
    <nav className="mobile-tab-bar"><NavigationLink to="/" icon={<Home />} label="Home" currentPath={location.pathname} /><NavigationLink to="/imports/new" icon={<Plus />} label="Import" currentPath={location.pathname} /><NavigationLink to="/settings" icon={<Settings />} label="Settings" currentPath={location.pathname} /></nav>
    <ConfirmationDialog open={confirmingLogout} title="Sign out?" description="You will need to authenticate again to access this private workspace." confirmLabel="Sign out" pendingLabel="Signing out…" pending={loggingOut} onOpenChange={setConfirmingLogout} onConfirm={() => { setLoggingOut(true); void onLogout(); }} />
  </div>;
}

function NavigationLink({ to, icon, label, currentPath }: { to: string; icon: ReactNode; label: string; currentPath: string }) {
  const active = to === "/" ? currentPath === "/" : currentPath.startsWith(to);
  return <Link to={to} className={`navigation-link ${active ? "active" : ""}`}>{icon}<span>{label}</span></Link>;
}

function DesktopConversationNavigation() {
  const conversations = useConversationList();
  const { conversationId } = useParams();
  return <div className="desktop-conversations"><p className="navigation-label">Conversations</p>{conversations.data?.map((conversation) => <Link key={conversation._id} to={`/conversations/${conversation._id}/insights`} className={`desktop-conversation ${conversationId === conversation._id ? "active" : ""}`}><span className="avatar">{createInitials(conversation.title)}</span><span><strong>{conversation.title}</strong><small>{conversation.messageCount.toLocaleString()} messages</small></span><StatusDot status={conversation.analysisStatus === "cancelled" ? "completed" : conversation.analysisStatus} /></Link>)}</div>;
}

function HomeScreen() {
  const conversations = useConversationList();
  const pendingImports = useQuery({ queryKey: ["pending-imports"], queryFn: listPendingImports });
  return <Page title="Conversations" description="Your private relationship workspace" action={<Button asChild><Link to="/imports/new"><Plus /> Import</Link></Button>}>
    {(pendingImports.data?.length ?? 0) > 0 && <section className="home-section"><SectionHeading title="Pending imports" count={pendingImports.data!.length} /><div className="native-list">{pendingImports.data!.map((item) => <Link className="native-list-row" to={`/imports/${item.uploadId}`} key={item.uploadId}><span className="row-icon"><Upload /></span><span className="row-copy"><strong>{item.fileName}</strong><small>{item.metrics.importableMessages.toLocaleString()} messages · Continue review</small></span><ChevronRight /></Link>)}</div></section>}
    <section className="home-section"><SectionHeading title="All conversations" count={conversations.data?.length ?? 0} />{conversations.data?.length ? <div className="native-list">{conversations.data.map((conversation) => <ConversationRow key={conversation._id} conversation={conversation} />)}</div> : <EmptyHome />}</section>
  </Page>;
}

function ConversationRow({ conversation }: { conversation: Conversation }) {
  const progress = conversation.processingProgress;
  const percentage = progress?.total ? Math.round(progress.completed / progress.total * 100) : null;
  return <Link className="native-list-row conversation-row" to={`/conversations/${conversation._id}/insights`}><span className="avatar large">{createInitials(conversation.title)}</span><span className="row-copy"><strong>{conversation.title}</strong><small>{formatConversationRange(conversation)} · {conversation.messageCount.toLocaleString()} messages</small>{["pending", "processing"].includes(conversation.analysisStatus) && percentage !== null && <progress value={percentage} max={100} />}</span><StatusDot status={conversation.analysisStatus === "cancelled" ? "completed" : conversation.analysisStatus} /><ChevronRight /></Link>;
}

function NewImportScreen() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [language, setLanguage] = useState<AnalysisLanguage>("en");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const preview = useMutation({ mutationFn: previewConversation, onSuccess: async (result) => { await queryClient.invalidateQueries({ queryKey: ["pending-imports"] }); navigate(`/imports/${result.uploadId}`); }, onError: (error) => { setUploadProgress(null); toast.error("Upload failed", { description: errorText(error) }); } });
  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploadProgress(0);
    preview.mutate({ file, language, onProgress: setUploadProgress });
    event.target.value = "";
  }
  return <PageWithBack title="Import conversation" backTo="/" description="Choose a WhatsApp ZIP export. Text and voice notes are analyzed; other media is ignored."><Card className="focused-card"><CardContent><div className="form-stack"><label><span>Insight language</span><Select value={language} onValueChange={(value) => setLanguage(value as AnalysisLanguage)} disabled={preview.isPending}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="en">English</SelectItem><SelectItem value="es">Español</SelectItem></SelectContent></Select></label><label className={`file-drop-zone ${preview.isPending ? "busy" : ""}`}><Upload /><strong>{preview.isPending ? "Uploading conversation…" : "Choose WhatsApp export"}</strong><span>{uploadProgress === null ? "ZIP files up to 10 GB" : `${uploadProgress}% uploaded`}</span>{uploadProgress !== null && <progress value={uploadProgress} max={100} />}<input type="file" accept=".zip,application/zip" disabled={preview.isPending} onChange={chooseFile} /></label><p className="supporting-copy">Keep this page open while the file uploads. After upload, the pending import is retained so you can review it later.</p></div></CardContent></Card></PageWithBack>;
}

function ImportReviewScreen() {
  const { uploadId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pendingImports = useQuery({ queryKey: ["pending-imports"], queryFn: listPendingImports });
  const configurations = useQuery({ queryKey: ["provider-configurations"], queryFn: listProviderConfigurations });
  const initialPreview = pendingImports.data?.find((item) => item.uploadId === uploadId);
  if (pendingImports.isPending) return <LoadingPage />;
  if (!initialPreview) return <MissingPage title="Import not found" backTo="/" />;
  return <ImportReviewForm key={`${initialPreview.uploadId}-${initialPreview.analysisLanguage}`} initialPreview={initialPreview} configuredProviders={(configurations.data ?? []).map((item) => item.provider)} onFinished={async (conversationId) => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversations"] }), queryClient.invalidateQueries({ queryKey: ["pending-imports"] })]); navigate(`/conversations/${conversationId}/insights`); }} onDiscarded={async () => { await queryClient.invalidateQueries({ queryKey: ["pending-imports"] }); navigate("/"); }} />;
}

function ImportReviewForm({ initialPreview, configuredProviders, onFinished, onDiscarded }: { initialPreview: ImportPreview; configuredProviders: AiProvider[]; onFinished(conversationId: string): Promise<void>; onDiscarded(): Promise<void> }) {
  const [preview, setPreview] = useState(initialPreview);
  const [dateFrom, setDateFrom] = useState(toDateInput(preview.availableDateRange.from));
  const [dateTo, setDateTo] = useState(toDateInput(preview.availableDateRange.to));
  const [provider, setProvider] = useState<AiProvider>(configuredProviders[0] ?? "openai");
  const providerModels = ANALYSIS_MODEL_OPTIONS.filter((item) => item.provider === provider);
  const [model, setModel] = useState<string>(providerModels[0]?.model ?? "gpt-5.4-mini");
  const [confirmation, setConfirmation] = useState<"import" | "discard" | null>(null);
  const [excludedExternalIds, setExcludedExternalIds] = useState(() => new Set(initialPreview.excludedExternalIds ?? []));
  const [costItemAction, setCostItemAction] = useState<ImportCostReviewItem | null>(null);
  const [estimateNeedsUpdate, setEstimateNeedsUpdate] = useState(false);
  const queryClient = useQueryClient();
  const estimate = useMutation({
    mutationFn: () => refreshImportPreview(preview.uploadId, startOfDay(dateFrom), endOfDay(dateTo), provider, model, [...excludedExternalIds]),
    onSuccess: (result) => {
      setPreview(result);
      setExcludedExternalIds(new Set(result.excludedExternalIds ?? []));
      setEstimateNeedsUpdate(false);
      void queryClient.invalidateQueries({ queryKey: ["pending-imports"] });
    },
  });
  const importMutation = useMutation({ mutationFn: importConversation, onSuccess: async (result) => { setConfirmation(null); toast[result.importedMessages ? "success" : "info"](result.importedMessages ? "Conversation imported" : "No new messages found", { description: result.importedMessages ? `${result.importedMessages.toLocaleString()} messages added.` : `${result.duplicateMessages.toLocaleString()} duplicates were already imported.` }); await onFinished(result.conversationId); }, onError: (error) => toast.error("Import failed", { description: errorText(error) }) });
  const discard = useMutation({ mutationFn: () => discardImport(preview.uploadId), onSuccess: onDiscarded });
  const saveExclusions = useMutation({
    mutationFn: (nextExcludedExternalIds: string[]) => savePendingImportExclusions(preview.uploadId, nextExcludedExternalIds),
    onSuccess: (savedExternalIds) => {
      const saved = new Set(savedExternalIds);
      setExcludedExternalIds(saved);
      setPreview((current) => ({
        ...current,
        excludedExternalIds: savedExternalIds,
        costReview: {
          ...(current.costReview ?? { totalItems: 0, items: [] }),
          items: (current.costReview?.items ?? []).map((item) => ({ ...item, excluded: saved.has(item.externalId) })),
        },
      }));
      setCostItemAction(null);
      setEstimateNeedsUpdate(true);
      void queryClient.invalidateQueries({ queryKey: ["pending-imports"] });
    },
  });
  useEffect(() => { const next = ANALYSIS_MODEL_OPTIONS.find((item) => item.provider === provider)?.model; if (next && !providerModels.some((item) => item.model === model)) setModel(next); }, [model, provider, providerModels]);
  useEffect(() => { setPreview((current) => applySelectedModelPricing(current, model)); setEstimateNeedsUpdate(true); }, [model]);
  const providerConfigured = configuredProviders.includes(provider);
  function persistCostItemChoice() {
    if (!costItemAction) return;
    const next = new Set(excludedExternalIds);
    if (next.has(costItemAction.externalId)) next.delete(costItemAction.externalId);
    else next.add(costItemAction.externalId);
    saveExclusions.mutate([...next]);
  }
  return <>
    <PageWithBack title="Review import" backTo="/" description={preview.fileName}>
      <div className="review-layout">
        <section className="metrics-grid"><Metric label="Messages" value={preview.metrics.importableMessages.toLocaleString()} /><Metric label="Voice notes" value={preview.metrics.voiceNotes.toLocaleString()} /><Metric label="Excluded" value={(preview.metrics.excludedMessages ?? excludedExternalIds.size).toLocaleString()} /><Metric label="Estimated savings" value={formatUsd(preview.estimatedCost.excludedSavingsUsd ?? 0)} /></section>
        <Card className="focused-card"><CardContent><div className="form-stack"><div className="field-grid"><label><span>From</span><Input type="date" value={dateFrom} min={toDateInput(preview.availableDateRange.from)} max={dateTo} onChange={(event) => { setDateFrom(event.target.value); setEstimateNeedsUpdate(true); }} /></label><label><span>To</span><Input type="date" value={dateTo} min={dateFrom} max={toDateInput(preview.availableDateRange.to)} onChange={(event) => { setDateTo(event.target.value); setEstimateNeedsUpdate(true); }} /></label></div><Button variant={estimateNeedsUpdate ? "default" : "outline"} onClick={() => estimate.mutate()} disabled={estimate.isPending}>{estimate.isPending ? "Recalculating…" : estimateNeedsUpdate ? "Recalculate cost and metrics" : "Cost and metrics are up to date"}</Button><div className="field-grid"><label><span>Provider</span><Select value={provider} onValueChange={(value) => { setProvider(value as AiProvider); setEstimateNeedsUpdate(true); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{PROVIDERS.map((item) => <SelectItem value={item} key={item}>{providerLabel(item)}{configuredProviders.includes(item) ? "" : " · setup required"}</SelectItem>)}</SelectContent></Select></label><label><span>Model</span><Select value={model} onValueChange={setModel}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{providerModels.map((item) => <SelectItem value={item.model} key={item.model}>{item.label}</SelectItem>)}</SelectContent></Select></label></div><div className="cost-panel"><span>Estimated processing cost</span><strong>{formatUsd(preview.estimatedCost.totalUsd)}</strong><small>{formatUsd(preview.estimatedCost.transcriptionUsd)} transcription + {formatUsd(preview.estimatedCost.analysisUsd)} analysis{estimateNeedsUpdate ? " · recalculate after exclusions" : ""}</small></div>{!providerConfigured && <Button asChild variant="outline"><Link to="/settings/providers"><KeyRound /> Configure {providerLabel(provider)}</Link></Button>}</div></CardContent></Card>
        <ImportCostReview preview={preview} excludedExternalIds={excludedExternalIds} pending={saveExclusions.isPending} onChange={setCostItemAction} />
        <div className="page-actions import-final-actions"><Button variant="outline" className="delete-button" onClick={() => setConfirmation("discard")} disabled={discard.isPending || importMutation.isPending}>Discard</Button><Button onClick={() => setConfirmation("import")} disabled={!providerConfigured || importMutation.isPending || estimateNeedsUpdate}>{estimateNeedsUpdate ? "Recalculate before importing" : importMutation.isPending ? "Importing…" : "Import and analyze"}</Button></div>
      </div>
    </PageWithBack>
    <ConfirmationDialog open={Boolean(costItemAction)} title={costItemAction && excludedExternalIds.has(costItemAction.externalId) ? "Include this item again?" : "Exclude this item from import?"} description={costItemAction && excludedExternalIds.has(costItemAction.externalId) ? "The item will be stored and processed when you import this conversation." : "The item will not be stored, transcribed, or analyzed. Recalculate afterward to see the exact savings."} confirmLabel={costItemAction && excludedExternalIds.has(costItemAction.externalId) ? "Include item" : "Exclude item"} pendingLabel="Saving…" pending={saveExclusions.isPending} danger={Boolean(costItemAction && !excludedExternalIds.has(costItemAction.externalId))} onOpenChange={(open) => { if (!open) setCostItemAction(null); }} onConfirm={persistCostItemChoice} />
    <ConfirmationDialog open={confirmation === "discard"} title="Discard this pending import?" description="The uploaded ZIP and its preview will be permanently removed." confirmLabel="Discard import" pendingLabel="Discarding…" pending={discard.isPending} danger onOpenChange={(open) => { if (!open) setConfirmation(null); }} onConfirm={() => discard.mutate()} />
    <ConfirmationDialog open={confirmation === "import"} title="Import and start analysis?" description={`This will persist ${preview.metrics.importableMessages.toLocaleString()} messages, exclude ${excludedExternalIds.size.toLocaleString()} selected items, and may incur an estimated ${formatUsd(preview.estimatedCost.totalUsd)} in provider costs.`} confirmLabel="Import and analyze" pendingLabel="Importing…" pending={importMutation.isPending} onOpenChange={(open) => { if (!open) setConfirmation(null); }} onConfirm={() => importMutation.mutate({ uploadId: preview.uploadId, language: preview.analysisLanguage, dateFrom: startOfDay(dateFrom), dateTo: endOfDay(dateTo), excludedExternalIds: [...excludedExternalIds], analysisProvider: provider, analysisModel: model })} />
  </>;
}

function ImportCostReview({ preview, excludedExternalIds, pending, onChange }: { preview: ImportPreview; excludedExternalIds: Set<string>; pending: boolean; onChange(item: ImportCostReviewItem): void }) {
  const items = preview.costReview?.items ?? [];
  return <section className="cost-review"><div className="cost-review-heading"><div><p className="eyebrow">Cost review</p><h2>Largest items</h2><p>Review the messages and voice notes with the highest variable processing cost before importing.</p></div><strong>{items.length} of {preview.costReview?.totalItems ?? 0}</strong></div>{items.length === 0 ? <Card><CardContent><p className="supporting-copy">Recalculate the preview to identify expensive messages and voice notes.</p></CardContent></Card> : <div className="cost-review-list">{items.map((item) => { const excluded = excludedExternalIds.has(item.externalId); return <Card key={item.externalId} className={`cost-review-item ${excluded ? "excluded" : ""}`}><CardContent><div className="cost-review-top"><span className="row-icon">{item.kind === "audio" ? <Mic2 /> : <FileText />}</span><span><strong>{item.senderName ?? "System"}</strong><small>{new Date(item.sentAt).toLocaleString()} · {describeCostItemSize(item)}</small></span><b>{formatUsd(item.estimatedCostUsd)}</b></div>{item.excerpt && <p>{item.excerpt}</p>}<div className="cost-review-actions"><Button asChild variant="ghost"><Link to={`/imports/${preview.uploadId}/items/${encodeURIComponent(item.externalId)}`}><Eye /> Review</Link></Button><Button variant="outline" className={excluded ? "" : "delete-button"} onClick={() => onChange(item)} disabled={pending}>{excluded ? <><RotateCcw /> Include</> : <><Ban /> Exclude</>}</Button></div></CardContent></Card>; })}</div>}</section>;
}

function ImportCostItemScreen() {
  const { uploadId = "", externalId = "" } = useParams();
  const queryClient = useQueryClient();
  const [confirmingChange, setConfirmingChange] = useState(false);
  const pendingImports = useQuery({ queryKey: ["pending-imports"], queryFn: listPendingImports });
  const detail = useQuery({ queryKey: ["pending-import-item", uploadId, externalId], queryFn: () => getPendingImportItem(uploadId, externalId) });
  const pendingImport = pendingImports.data?.find((item) => item.uploadId === uploadId);
  const excludedExternalIds = new Set(pendingImport?.excludedExternalIds ?? []);
  const excluded = excludedExternalIds.has(externalId);
  const costItem = pendingImport?.costReview?.items.find((item) => item.externalId === externalId);
  const saveExclusion = useMutation({
    mutationFn: () => {
      const next = new Set(excludedExternalIds);
      if (excluded) next.delete(externalId); else next.add(externalId);
      return savePendingImportExclusions(uploadId, [...next]);
    },
    onSuccess: async () => {
      setConfirmingChange(false);
      await queryClient.invalidateQueries({ queryKey: ["pending-imports"] });
      toast.success(excluded ? "Item included" : "Item excluded", { description: "Recalculate the import preview to update the exact cost." });
    },
  });
  if (detail.isPending || pendingImports.isPending) return <LoadingPage />;
  if (!detail.data || !pendingImport) return <MissingPage title="Import item not found" backTo={`/imports/${uploadId}`} />;
  return <><PageWithBack title={detail.data.kind === "audio" ? "Review voice note" : "Review message"} backTo={`/imports/${uploadId}`} description={`${detail.data.senderName ?? "System"} · ${new Date(detail.data.sentAt).toLocaleString()}`}><div className="import-item-detail"><div className="import-item-summary"><span className="row-icon">{detail.data.kind === "audio" ? <Mic2 /> : <FileText />}</span><span><strong>{costItem ? formatUsd(costItem.estimatedCostUsd) : "Cost unavailable"}</strong><small>{costItem ? describeCostItemSize(costItem) : detail.data.kind}</small></span><Button variant="outline" className={excluded ? "" : "delete-button"} onClick={() => setConfirmingChange(true)}>{excluded ? <><RotateCcw /> Include</> : <><Ban /> Exclude</>}</Button></div>{detail.data.kind === "audio" ? <audio className="import-review-audio" controls preload="metadata" crossOrigin="use-credentials" src={getPendingImportAudioUrl(uploadId, externalId)} /> : <Card><CardContent><p className="import-review-text">{detail.data.text}</p></CardContent></Card>}</div></PageWithBack><ConfirmationDialog open={confirmingChange} title={excluded ? "Include this item again?" : "Exclude this item from import?"} description={excluded ? "The item will be stored and processed when you import this conversation." : "The item will not be stored, transcribed, or analyzed."} confirmLabel={excluded ? "Include item" : "Exclude item"} pendingLabel="Saving…" pending={saveExclusion.isPending} danger={!excluded} onOpenChange={setConfirmingChange} onConfirm={() => saveExclusion.mutate()} /></>;
}

function SettingsScreen() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  async function signOut() { await authClient.signOut(); queryClient.clear(); navigate("/login", { replace: true }); }
  return <><Page title="Settings" description="Account and analysis configuration"><div className="native-list"><Link className="native-list-row" to="/settings/providers"><span className="row-icon"><KeyRound /></span><span className="row-copy"><strong>AI providers</strong><small>Manage OpenAI, Anthropic, and Gemini keys</small></span><ChevronRight /></Link><button className="native-list-row native-list-button" onClick={() => setConfirmingLogout(true)}><span className="row-icon"><LogOut /></span><span className="row-copy"><strong>Sign out</strong><small>Close this private workspace on this device</small></span><ChevronRight /></button></div></Page><ConfirmationDialog open={confirmingLogout} title="Sign out?" description="You will need to authenticate again to access this private workspace." confirmLabel="Sign out" pendingLabel="Signing out…" pending={loggingOut} onOpenChange={setConfirmingLogout} onConfirm={() => { setLoggingOut(true); void signOut(); }} /></>;
}

function ProviderSettingsScreen() {
  const queryClient = useQueryClient();
  const configurations = useQuery({ queryKey: ["provider-configurations"], queryFn: listProviderConfigurations });
  const [provider, setProvider] = useState<AiProvider>("openai");
  const [apiKey, setApiKey] = useState("");
  const [confirmation, setConfirmation] = useState<"save" | "remove" | null>(null);
  const current = configurations.data?.find((item) => item.provider === provider);
  const save = useMutation({ mutationFn: () => saveProviderConfiguration(provider, apiKey), onSuccess: async () => { setConfirmation(null); setApiKey(""); await queryClient.invalidateQueries({ queryKey: ["provider-configurations"] }); toast.success(`${providerLabel(provider)} key saved`); } });
  const remove = useMutation({ mutationFn: () => deleteProviderConfiguration(provider), onSuccess: async () => { setConfirmation(null); await queryClient.invalidateQueries({ queryKey: ["provider-configurations"] }); toast.success(`${providerLabel(provider)} key removed`); } });
  return <><PageWithBack title="AI providers" backTo="/settings" description="Keys are encrypted before storage and only decrypted inside workers for your jobs."><Card className="focused-card"><CardContent><div className="form-stack"><label><span>Provider</span><Select value={provider} onValueChange={(value) => { setProvider(value as AiProvider); setApiKey(""); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{PROVIDERS.map((item) => <SelectItem value={item} key={item}>{providerLabel(item)}</SelectItem>)}</SelectContent></Select></label><label><span>API key</span><Input type="password" value={apiKey} placeholder={current ? `Configured: ${current.keyHint}` : "Paste API key"} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" /></label><div className="page-actions">{current && <Button variant="outline" className="delete-button" onClick={() => setConfirmation("remove")} disabled={remove.isPending}>Remove key</Button>}<Button onClick={() => setConfirmation("save")} disabled={apiKey.trim().length < 8 || save.isPending}>{save.isPending ? "Saving…" : "Save key"}</Button></div></div></CardContent></Card></PageWithBack><ConfirmationDialog open={confirmation === "save"} title={`${current ? "Replace" : "Save"} ${providerLabel(provider)} key?`} description="Future transcription or analysis jobs may use this credential and incur charges with the provider." confirmLabel={current ? "Replace key" : "Save key"} pendingLabel="Saving…" pending={save.isPending} onOpenChange={(open) => { if (!open) setConfirmation(null); }} onConfirm={() => save.mutate()} /><ConfirmationDialog open={confirmation === "remove"} title={`Remove ${providerLabel(provider)} key?`} description="New jobs using this provider will fail until another key is configured." confirmLabel="Remove key" pendingLabel="Removing…" pending={remove.isPending} danger onOpenChange={(open) => { if (!open) setConfirmation(null); }} onConfirm={() => remove.mutate()} /></>;
}

function NavigateToConversationInsights() { const { conversationId } = useParams(); return <Navigate to={`/conversations/${conversationId}/insights`} replace />; }

function ConversationScreen() {
  const { conversationId = "", section = "insights" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const detail = useConversationDetail(conversationId);
  if (detail.isPending) return <LoadingPage />;
  if (!detail.data) return <MissingPage title="Conversation not found" backTo="/" />;
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }); void queryClient.invalidateQueries({ queryKey: ["conversations"] }); };
  const conversation = detail.data.conversation;
  return <div className="conversation-page"><header className="conversation-app-bar"><Button asChild size="icon" variant="ghost"><Link to="/"><ArrowLeft /></Link></Button><div><h1>{conversation.title}</h1><small>{conversation.messageCount.toLocaleString()} messages</small></div><Button asChild size="icon" variant="ghost"><Link to={`/conversations/${conversationId}/manage`}><Settings /></Link></Button></header><div className="conversation-summary"><p className="eyebrow">Conversation with</p><h1>{conversation.title}</h1><p>{formatConversationRange(conversation)} · {conversation.messageCount.toLocaleString()} messages</p></div>{["pending", "processing", "failed"].includes(conversation.analysisStatus) && <ProcessingState conversation={conversation} />}<nav className="conversation-tabs">{["insights", "candidates", "messages"].map((item) => <Link key={item} className={section === item ? "active" : ""} to={`/conversations/${conversationId}/${item}`}>{item}</Link>)}</nav><div className="conversation-section">{section === "insights" && <InsightsView detail={detail.data} onRefresh={refresh} onOpenEvidence={(messageId) => navigate(`/conversations/${conversationId}/messages/${messageId}`)} />}{section === "candidates" && <CandidatesView conversation={conversation} onOpenEvidence={(messageId) => navigate(`/conversations/${conversationId}/messages/${messageId}`)} />}{section === "messages" && <MessagesView conversation={conversation} messageHref={(messageId) => `/conversations/${conversationId}/messages/${messageId}`} />}{!["insights", "candidates", "messages"].includes(section) && <Navigate to={`/conversations/${conversationId}/insights`} replace />}</div></div>;
}

function MessageScreen() {
  const { conversationId = "", messageId = "" } = useParams();
  const message = useQuery({ queryKey: ["message", messageId], queryFn: () => getMessage(messageId) });
  return <PageWithBack title={message.data?.senderName ?? "Source message"} backTo={`/conversations/${conversationId}/messages`} description={message.data ? `${new Date(message.data.sentAt).toLocaleString()} · ${message.data.kind}` : "Loading message…"}>{message.data && <article className={`message detail-message ${message.data.kind}`}><div className="message-meta"><strong>{message.data.senderName ?? "System"}</strong><time>{new Date(message.data.sentAt).toLocaleString()}</time></div>{message.data.text && <p>{message.data.text}</p>}{message.data.kind === "audio" && <><AuthenticatedAudio messageId={message.data._id} preload="metadata" />{message.data.transcript?.text ? <p className="transcript">“{message.data.transcript.text}”</p> : <span className="processing-label">{message.data.transcriptionStatus ?? "No transcript"}</span>}</>}</article>}</PageWithBack>;
}

function ConversationManagementScreen() {
  const { conversationId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const detail = useConversationDetail(conversationId);
  const [title, setTitle] = useState("");
  const [action, setAction] = useState<"rename" | "delete" | "analyze" | "cancel" | null>(null);
  useEffect(() => { if (detail.data) setTitle(detail.data.conversation.title); }, [detail.data]);
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }), queryClient.invalidateQueries({ queryKey: ["conversations"] })]); setAction(null); };
  const rename = useMutation({ mutationFn: () => renameConversation(conversationId, title), onSuccess: refresh });
  const analyze = useMutation({ mutationFn: () => requestAnalysis(conversationId), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: () => cancelAnalysis(conversationId), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => deleteConversation(conversationId), onSuccess: async () => { queryClient.removeQueries({ queryKey: ["conversation", conversationId] }); await queryClient.invalidateQueries({ queryKey: ["conversations"] }); navigate("/"); } });
  const pdf = useMutation({ mutationFn: () => downloadInsightsPdf(conversationId, detail.data?.conversation.title ?? "insights"), onError: (error) => toast.error("PDF export failed", { description: errorText(error) }) });
  if (!detail.data) return <LoadingPage />;
  const conversation = detail.data.conversation;
  const busy = ["pending", "processing"].includes(conversation.analysisStatus);
  return <>
    <PageWithBack title="Conversation settings" backTo={`/conversations/${conversationId}/insights`} description="Manage this conversation and its analysis.">
      <div className="settings-stack">
        <Card><CardContent><div className="form-stack"><label><span>Conversation name</span><Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} /></label><Button onClick={() => setAction("rename")} disabled={!title.trim() || title.trim() === conversation.title || rename.isPending}>Save name</Button></div></CardContent></Card>
        <Card><CardContent><div className="settings-row"><span><strong>Insights report</strong><small>Download the current completed analysis.</small></span><Button variant="outline" onClick={() => pdf.mutate()} disabled={!detail.data.analysis || pdf.isPending}><Download /> PDF</Button></div><CostSummary cost={detail.data.cost} /></CardContent></Card>
        <Card><CardContent><div className="settings-row"><span><strong>{busy ? "Analysis in progress" : detail.data.analysis ? "Reanalyze conversation" : "Analyze conversation"}</strong><small>{busy ? "Stop queued work and ignore unfinished results." : "A new analysis run may incur provider costs."}</small></span><Button variant="outline" className={busy ? "delete-button" : ""} onClick={() => setAction(busy ? "cancel" : "analyze")}>{busy ? <X /> : <RefreshCcw />}{busy ? "Cancel" : detail.data.analysis ? "Reanalyze" : "Analyze"}</Button></div></CardContent></Card>
        <Card className="danger-zone"><CardContent><div className="settings-row"><span><strong>Delete conversation</strong><small>Messages, audio, transcripts, insights, and candidates are permanently removed.</small></span><Button variant="outline" className="delete-button" onClick={() => setAction("delete")}><Trash2 /> Delete</Button></div></CardContent></Card>
      </div>
    </PageWithBack>
    <ConfirmationDialog open={action === "rename"} title="Rename this conversation?" description={`The conversation will be shown as “${title.trim()}” throughout the app and in future reports.`} confirmLabel="Rename conversation" pendingLabel="Renaming…" pending={rename.isPending} onOpenChange={(open) => { if (!open) setAction(null); }} onConfirm={() => rename.mutate()} />
    <ConfirmationDialog open={action === "analyze"} title={detail.data.analysis ? "Start a paid reanalysis?" : "Start analysis?"} description={detail.data.analysis ? "Existing completed insights remain available until the new run finishes. Provider charges may apply." : "This starts provider processing using the conversation's selected model. Provider charges may apply."} confirmLabel={detail.data.analysis ? "Start reanalysis" : "Start analysis"} pendingLabel="Starting…" pending={analyze.isPending} onOpenChange={(open) => { if (!open) setAction(null); }} onConfirm={() => analyze.mutate()} />
    <ConfirmationDialog open={action === "cancel"} title="Cancel analysis?" description="Queued work will be removed. A provider request already in flight may finish, but its result will be ignored." confirmLabel="Cancel analysis" pendingLabel="Cancelling…" pending={cancel.isPending} danger onOpenChange={(open) => { if (!open) setAction(null); }} onConfirm={() => cancel.mutate()} />
    <ConfirmationDialog open={action === "delete"} title="Delete this conversation permanently?" description="Messages, audio, transcripts, insights, candidates, and corrections will be removed. This cannot be undone." confirmLabel="Delete conversation" pendingLabel="Deleting…" pending={remove.isPending} danger onOpenChange={(open) => { if (!open) setAction(null); }} onConfirm={() => remove.mutate()} />
  </>;
}

function AuthenticationScreen({ mode }: { mode: "sign-in" | "sign-up" }) {
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const signUp = mode === "sign-up";
  const authentication = useMutation({ mutationFn: async () => { const result = signUp ? await authClient.signUp.email({ name, email, password }) : await authClient.signIn.email({ email, password, rememberMe: true }); if (result.error) throw new Error(result.error.message); } });
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); authentication.mutate(); }
  return <main className="authentication-page"><section><div className="login-mark"><KeyRound /></div><p className="eyebrow">Private workspace</p><h1>{signUp ? "Create your workspace" : "Welcome back"}</h1><p>Your conversations, keys, and analyses remain isolated to your account.</p><form onSubmit={submit} className="form-stack">{signUp && <label><span>Name</span><Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" autoFocus /></label>}<label><span>Email</span><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" autoFocus={!signUp} /></label><label><span>Password</span><Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={signUp ? "new-password" : "current-password"} minLength={8} /></label>{authentication.error && <p className="error-note">{errorText(authentication.error)}</p>}<Button type="submit" disabled={!email.trim() || password.length < 8 || (signUp && !name.trim()) || authentication.isPending}>{authentication.isPending ? "Please wait…" : signUp ? "Create account" : "Sign in"}</Button></form><p className="auth-switch">{signUp ? "Already have an account?" : "New here?"} <Link to={signUp ? "/login" : "/signup"}>{signUp ? "Sign in" : "Create an account"}</Link></p></section></main>;
}

function Page({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) { return <div className="page"><header className="page-header"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</header>{children}</div>; }
function PageWithBack({ title, description, backTo, children }: { title: string; description?: string; backTo: string; children: ReactNode }) { return <div className="page"><header className="back-header"><Button asChild size="icon" variant="ghost"><Link to={backTo}><ArrowLeft /></Link></Button><div><h1>{title}</h1>{description && <p>{description}</p>}</div></header>{children}</div>; }
function SectionHeading({ title, count }: { title: string; count: number }) { return <div className="section-heading"><h2>{title}</h2><span>{count}</span></div>; }
function Metric({ label, value }: { label: string; value: string }) { return <div className="metric"><strong>{value}</strong><span>{label}</span></div>; }
function LoadingScreen() { return <main className="authentication-page"><div className="loading-indicator"><span /><p>Opening your workspace…</p></div></main>; }
function LoadingPage() { return <div className="page"><div className="loading-indicator"><span /><p>Loading…</p></div></div>; }
function MissingPage({ title, backTo }: { title: string; backTo: string }) { return <PageWithBack title={title} backTo={backTo}><p className="supporting-copy">This item may have been removed or belongs to another account.</p></PageWithBack>; }
function EmptyHome() { return <div className="empty-home"><Users /><h2>No conversations yet</h2><p>Import a WhatsApp ZIP to start building your private relationship map.</p><Button asChild><Link to="/imports/new"><Plus /> Import conversation</Link></Button></div>; }

function useConversationList() { return useQuery({ queryKey: ["conversations"], queryFn: listConversations, refetchInterval: 5_000 }); }
function useConversationDetail(conversationId: string) { return useQuery({ queryKey: ["conversation", conversationId], queryFn: () => getConversation(conversationId), refetchInterval: (query) => TERMINAL_ANALYSIS_STATUSES.includes(query.state.data?.conversation.analysisStatus ?? "") ? false : 4_000 }); }
function providerLabel(provider: AiProvider) { return provider === "openai" ? "OpenAI" : provider === "anthropic" ? "Anthropic" : "Google Gemini"; }
function toDateInput(value?: string) { return value?.slice(0, 10) ?? ""; }
function startOfDay(value: string) { return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : undefined; }
function endOfDay(value: string) { return value ? new Date(`${value}T23:59:59.999Z`).toISOString() : undefined; }
function formatDuration(seconds: number) { return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`; }
function describeCostItemSize(item: ImportCostReviewItem) {
  if (item.kind === "text") return `${(item.characterCount ?? 0).toLocaleString()} characters`;
  const duration = item.durationSeconds !== undefined ? formatDuration(item.durationSeconds) : "Unknown duration";
  return item.sizeBytes !== undefined ? `${duration} · ${formatBytes(item.sizeBytes)}` : duration;
}
function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function formatUsd(value: number) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(value); }
function errorText(error: unknown) { return error instanceof Error ? error.message : "Something went wrong"; }
