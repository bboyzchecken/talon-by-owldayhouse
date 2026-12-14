// The API surface of the internal tools, typed. Uses the shared axios instance
// from @odh/query, which attaches the bearer token from localStorage.
import { api } from "@odh/query";
import type {
  AccountingOverview,
  Activity,
  EgpImportResult,
  EgpListResponse,
  EgpSendResult,
  EgpSettings,
  EgpBrief,
  CalendarResponse,
  EgpSettingsResponse,
  EgpView,
  CheckNameResponse,
  Contact,
  Deal,
  DuplicateLead,
  FileRow,
  FinanceOverview,
  ImportResponse,
  BillingContact,
  Payment,
  PaymentMethod,
  DocStatus,
  DocType,
  DocumentDetail,
  DocumentItem,
  DocumentRow,
  DocumentTotals,
  Product,
  InboundRequest,
  InboundStatus,
  InboxListResponse,
  KPIResult,
  Lead,
  ListResponse,
  Meta,
  OwnershipLog,
  Setting,
  SimilarLead,
  Stage,
  Target,
  TaxDue,
  TaxFiling,
  TaxForm,
  TaxMonth,
  TaxSettings,
  TodayResponse,
  User,
} from "./types";

/** The error shape every endpoint returns: {"error": "..."} plus extras. */
export interface ApiErrorBody {
  error?: string;
  fields?: Record<string, string>;
  duplicate?: DuplicateLead;
  similar?: SimilarLead[];
  needs_confirm?: boolean;
  matched_on?: string;
  /** "period_filed": the change moves a tax month already filed. */
  code?: string;
  periods?: string[];
}

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error ?? "เกิดข้อผิดพลาด");
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

interface AxiosLikeError {
  response?: { status: number; data?: ApiErrorBody };
  message?: string;
}

/** Turn an axios rejection into an ApiError so callers can read `.body`. */
export function toApiError(error: unknown): ApiError {
  const candidate = error as AxiosLikeError;
  if (candidate?.response) {
    return new ApiError(candidate.response.status, candidate.response.data ?? {});
  }
  return new ApiError(0, { error: candidate?.message ?? "ติดต่อเซิร์ฟเวอร์ไม่ได้" });
}

async function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  try {
    const response = await api.get<T>(url, { params });
    return response.data;
  } catch (error) {
    throw toApiError(error);
  }
}

/**
 * POST a file. The shared axios client defaults to JSON, and axios turns a
 * FormData into a JSON string whenever the content type says JSON, so the
 * file would never arrive. Saying multipart keeps it as FormData; the browser
 * then sets the real Content-Type, boundary included.
 */
async function postForm<T>(url: string, body: FormData): Promise<T> {
  try {
    const response = await api.post<T>(url, body, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  } catch (error) {
    throw toApiError(error);
  }
}

async function send<T>(
  method: "post" | "patch" | "put" | "delete",
  url: string,
  data?: unknown,
): Promise<T> {
  try {
    const response = await api.request<T>({ method, url, data });
    return response.data;
  } catch (error) {
    throw toApiError(error);
  }
}

/**
 * Run a change that may touch a tax month already filed. The API refuses it
 * with code "period_filed" until the person confirms; then it runs again
 * with ?confirm_filed=1 and the change is logged on the document.
 */
async function confirmingFiled<T>(run: (query: string) => Promise<T>): Promise<T> {
  try {
    return await run("");
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 409 &&
      error.body.code === "period_filed" &&
      typeof window !== "undefined" &&
      window.confirm(`${error.message}\n\nยืนยันทำต่อหรือไม่?`)
    ) {
      return run("?confirm_filed=1");
    }
    throw error;
  }
}

// --- auth and accounts ------------------------------------------------------

export interface LoginResult {
  token: string;
  expires_at: string;
  user: User;
}

export const auth = {
  login: (username: string, password: string) =>
    send<LoginResult>("post", "/auth/login", { username, password }),
  me: () => get<User>("/api/me"),
  changePassword: (currentPassword: string, newPassword: string) =>
    send<{ status: string }>("patch", "/api/me/password", {
      current_password: currentPassword,
      new_password: newPassword,
    }),
};

export const meta = {
  get: () => get<Meta>("/api/meta"),
};

export interface CreateUserResult {
  user: User;
  password?: string;
  note?: string;
}

export const admin = {
  listUsers: () => get<ListResponse<User>>("/api/admin/users", { limit: 100 }),
  createUser: (body: { username: string; name: string; role: string; password?: string }) =>
    send<CreateUserResult>("post", "/api/admin/users", body),
  updateUser: (id: number, body: { name?: string; role?: string; status?: string }) =>
    send<User>("patch", `/api/admin/users/${id}`, body),
  resetPassword: (id: number, password?: string) =>
    send<CreateUserResult>("post", `/api/admin/users/${id}/password`, { password: password ?? "" }),
  listSettings: () => get<{ data: Setting[] }>("/api/admin/settings"),
  setCutoff: (value: string) =>
    send<Setting>("put", "/api/admin/settings/sales_existing_cutoff", { value }),
  recentOwnershipLogs: (limit = 100) =>
    get<{ data: OwnershipLog[] }>("/api/leads/ownership-logs", { limit }),
};

// --- leads ------------------------------------------------------------------

export interface LeadListFilters {
  page?: number;
  limit?: number;
  owner_user_id?: number;
  owner_type?: string;
  stage?: string;
  industry?: string;
  source?: string;
  search?: string;
  due_today?: boolean;
  do_not_pitch?: boolean;
  mine?: boolean;
  sort?: string;
}

export interface CreateLeadBody {
  name: string;
  tax_id?: string;
  website?: string;
  industry: string;
  source: string;
  source_detail?: string;
  utm_source?: string;
  utm_campaign?: string;
  owner_type?: string;
  owner_user_id?: number;
  interests?: string[];
  estimated_value?: number;
  next_action?: string;
  next_action_date?: string;
  notes?: string;
  do_not_pitch?: boolean;
  do_not_pitch_reason?: string;
  confirm_similar?: boolean;
  contact?: {
    name: string;
    position?: string;
    phone?: string;
    line_id?: string;
    email?: string;
    note?: string;
  };
}

/** Only the fields a PATCH may change — ownership is not one of them. */
export type UpdateLeadBody = Partial<Omit<CreateLeadBody, "contact" | "owner_type" | "owner_user_id">>;

export const leads = {
  list: (filters: LeadListFilters) =>
    get<ListResponse<Lead>>("/api/leads", {
      ...filters,
      due_today: filters.due_today ? 1 : undefined,
      do_not_pitch: filters.do_not_pitch ? 1 : undefined,
      mine: filters.mine ? 1 : undefined,
    }),
  get: (id: number) => get<{ lead: Lead; can_edit: boolean }>(`/api/leads/${id}`),
  check: (name: string, taxId?: string) =>
    get<CheckNameResponse>("/api/leads/check", { name, tax_id: taxId || undefined }),
  create: (body: CreateLeadBody) => send<Lead>("post", "/api/leads", body),
  update: (id: number, body: UpdateLeadBody) => send<Lead>("patch", `/api/leads/${id}`, body),
  changeStage: (
    id: number,
    body: { stage: Stage; lost_reason?: string; deal?: { service: string; amount: number; won_at?: string } },
  ) => send<Lead>("post", `/api/leads/${id}/stage`, body),
  assign: (id: number, body: { owner_type: string; owner_user_id?: number; note?: string }) =>
    send<Lead>("post", `/api/leads/${id}/assign`, body),
  today: (userId?: number) => get<TodayResponse>("/api/leads/today", { user_id: userId }),

  /** Move many leads to "ไม่รับงาน" at once; leads one may not edit come back in skipped. */
  decline: (ids: number[], reason: string) =>
    send<{ updated: number; skipped: { id: number; reason: string }[] }>("post", "/api/leads/decline", { ids, reason }),
  stageCounts: (params: { user_id?: number; mine?: boolean }) =>
    get<{ stages: Stage[]; counts: Record<string, number> }>("/api/leads/stages", {
      user_id: params.user_id,
      mine: params.mine ? 1 : undefined,
    }),
  ownershipLogs: (id: number) => get<{ data: OwnershipLog[] }>(`/api/leads/${id}/ownership-logs`),

  contacts: {
    list: (leadId: number) => get<{ data: Contact[] }>(`/api/leads/${leadId}/contacts`),
    create: (leadId: number, body: Partial<Contact> & { name: string }) =>
      send<Contact>("post", `/api/leads/${leadId}/contacts`, body),
    update: (leadId: number, contactId: number, body: Partial<Contact> & { name: string }) =>
      send<Contact>("patch", `/api/leads/${leadId}/contacts/${contactId}`, body),
    remove: (leadId: number, contactId: number) =>
      send<{ status: string }>("delete", `/api/leads/${leadId}/contacts/${contactId}`),
  },

  activities: {
    list: (leadId: number) => get<{ data: Activity[] }>(`/api/leads/${leadId}/activities`),
    create: (
      leadId: number,
      body: { type: string; happened_at?: string; summary?: string; next_action?: string; next_action_date?: string },
    ) => send<Activity>("post", `/api/leads/${leadId}/activities`, body),
    remove: (leadId: number, activityId: number) =>
      send<{ status: string }>("delete", `/api/leads/${leadId}/activities/${activityId}`),
  },

  deals: {
    list: (leadId: number) => get<{ data: Deal[] }>(`/api/leads/${leadId}/deals`),
  },

  files: {
    list: (leadId: number) => get<{ data: FileRow[] }>(`/api/leads/${leadId}/files`),
  },
};

// --- KPI and targets --------------------------------------------------------

export const kpi = {
  get: (params: { year?: number; quarter?: number; month?: number; user_id?: number }) =>
    get<KPIResult>("/api/leads/kpi", params),
  targets: (params: { year?: number; quarter?: number }) =>
    get<{ data: Target[]; year: number; quarter: number; defaults: Record<string, number> }>(
      "/api/leads/targets",
      params,
    ),
  saveTarget: (body: {
    user_id: number;
    year: number;
    quarter: number;
    revenue_target: number;
    proposals_target: number;
    meetings_target: number;
  }) => send<Target>("put", "/api/leads/targets", body),
};

// --- files (shared by every tool) -------------------------------------------

interface UploadURLResponse {
  file: FileRow;
  upload_url: string;
  method: string;
  headers: Record<string, string>;
  content_type: string;
}

export const files = {
  /**
   * Upload straight to Cloudflare R2: ask the API for a presigned PUT, send the
   * bytes to R2, then confirm so the API can read the real size back. The bytes
   * never pass through our server.
   */
  upload: async (ownerType: string, ownerId: number, file: File): Promise<FileRow> => {
    const presigned = await send<UploadURLResponse>("post", "/api/files/upload-url", {
      owner_type: ownerType,
      owner_id: ownerId,
      filename: file.name,
      size: file.size,
    });

    // A bucket without a CORS policy makes the browser block this request
    // outright: fetch() rejects with a network error instead of returning a
    // status, so both paths need the same clear message.
    const r2Failed = "อัปโหลดไฟล์ไป R2 ไม่สำเร็จ — แจ้งแอดมินให้ตรวจการตั้งค่า CORS ของ bucket";
    let put: Response;
    try {
      put = await fetch(presigned.upload_url, {
        method: presigned.method ?? "PUT",
        headers: presigned.headers,
        body: file,
      });
    } catch {
      throw new ApiError(0, { error: r2Failed });
    }
    if (!put.ok) {
      throw new ApiError(put.status, { error: r2Failed });
    }

    return send<FileRow>("post", `/api/files/${presigned.file.id}/confirm`);
  },

  downloadURL: (id: number, inline = false) =>
    get<{ download_url: string; expires_at: string; filename: string }>(
      `/api/files/${id}/download-url`,
      inline ? { inline: 1 } : undefined,
    ),

  remove: (id: number) => send<{ status: string }>("delete", `/api/files/${id}`),

  list: (ownerType: string, ownerId: number) =>
    get<{ data: FileRow[] }>("/api/files", { owner_type: ownerType, owner_id: ownerId }),
};

// --- CSV import and export --------------------------------------------------

export const csv = {
  /** Two-pass import: preview first, then commit. */
  import: async (
    form: {
      file: File;
      mode: "preview" | "commit";
      source?: string;
      source_detail?: string;
      owner_type?: string;
      owner_user_id?: number;
      confirm_similar?: boolean;
    },
  ): Promise<ImportResponse> => {
    const body = new FormData();
    body.append("file", form.file);
    body.append("mode", form.mode);
    if (form.source) body.append("source", form.source);
    if (form.source_detail) body.append("source_detail", form.source_detail);
    if (form.owner_type) body.append("owner_type", form.owner_type);
    if (form.owner_user_id) body.append("owner_user_id", String(form.owner_user_id));
    if (form.confirm_similar) body.append("confirm_similar", "1");

    return postForm<ImportResponse>("/api/leads/import", body);
  },

  /** Download the admin CSV export through the authenticated axios instance. */
  exportLeads: async (filters: LeadListFilters): Promise<void> => {
    try {
      const response = await api.get<Blob>("/api/leads/export", {
        params: filters,
        responseType: "blob",
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `odh-leads-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      throw toApiError(error);
    }
  },
};

// --- e-GP Radar (admin only) -------------------------------------------------

/** The team calendar: e-GP closing dates, meetings and follow-ups. */
export const calendar = {
  range: (from: string, to: string) => get<CalendarResponse>("/api/calendar", { from, to }),
};

export const egp = {
  list: (view: EgpView) => get<EgpListResponse>("/api/egp/announcements", { view }),

  /** The file from e-GP's own "Export .CSV" button. */
  importCSV: async (file: File): Promise<EgpImportResult> => {
    const body = new FormData();
    body.append("file", file);
    return postForm<EgpImportResult>("/api/egp/import", body);
  },

  /** follow_up_moved: a sent project's lead now follows up before the new date. */
  setDeadline: (id: number, deadline: string) =>
    send<{ follow_up_moved: boolean }>("patch", `/api/egp/announcements/${id}`, { deadline_at: deadline }),

  send: (id: number, body: { owner_user_id?: number; lead_id?: number; confirm_similar?: boolean }) =>
    send<EgpSendResult>("post", `/api/egp/announcements/${id}/send`, body),

  skip: (id: number) => send<unknown>("post", `/api/egp/announcements/${id}/skip`),
  restore: (id: number) => send<unknown>("post", `/api/egp/announcements/${id}/restore`),
  shortlist: (id: number, on: boolean) => send<unknown>("post", `/api/egp/announcements/${id}/shortlist`, { on }),

  /** The starred projects as one Markdown brief to hand to Claude. */
  brief: () => get<EgpBrief>("/api/egp/export"),

  settings: () => get<EgpSettingsResponse>("/api/egp/settings"),
  saveSettings: (settings: EgpSettings) =>
    send<{ settings: EgpSettings }>("put", "/api/egp/settings", settings),
};

// --- Inbox: requests from the quote form on owldayhouse.com -----------------

export interface AcceptInboxBody {
  /** Add the request to this existing customer instead of registering one. */
  lead_id?: number;
  name?: string;
  industry?: string;
  owner_user_id?: number;
  confirm_similar?: boolean;
}

export const inbox = {
  list: (status: InboundStatus) => get<InboxListResponse>("/api/inbox", { status, limit: 100 }),
  counts: () => get<{ new: number }>("/api/inbox/counts"),
  accept: (id: number, body: AcceptInboxBody) => send<InboundRequest>("post", `/api/inbox/${id}/accept`, body),
  discard: (id: number, reason: string) => send<InboundRequest>("post", `/api/inbox/${id}/discard`, { reason }),
  /** Admin only: erase a request for good (a PDPA erasure request). */
  remove: (id: number) => send<void>("delete", `/api/inbox/${id}`),
};

// --- Documents ----------------------------------------------------------------

export interface DocumentBody {
  doc_type: DocType;
  contact_id: number;
  issued_date: string;
  due_date?: string;
  reference?: string;
  remark?: string;
  tax_status: number;
  discount?: string;
  items: DocumentItem[];
  received_tax_invoice_number?: string;
  received_tax_invoice_date?: string;
  input_vat_period?: string;
  /** Expenses only: the customer job this cost belongs to. */
  lead_id?: number;
}

export interface DocumentListFilters {
  doc_type?: DocType;
  status?: DocStatus;
  month?: string;
  search?: string;
  lead_id?: number;
  page?: number;
  limit?: number;
}

export const documents = {
  list: (filters: DocumentListFilters) =>
    get<{ items: DocumentRow[]; total: number }>("/api/docs", filters as Record<string, unknown>),
  get: (id: number) => get<DocumentDetail>(`/api/docs/${id}`),
  create: (body: DocumentBody) => send<DocumentRow>("post", "/api/docs", body),
  update: (id: number, body: DocumentBody) => send<DocumentRow>("put", `/api/docs/${id}`, body),
  remove: (id: number) => send<void>("delete", `/api/docs/${id}`),
  issue: (id: number) => confirmingFiled((q) => send<DocumentRow>("post", `/api/docs/${id}/issue${q}`)),
  void: (id: number, reason: string) =>
    confirmingFiled((q) => send<DocumentRow>("post", `/api/docs/${id}/void${q}`, { reason })),
  next: (id: number, docType: DocType) => send<DocumentRow>("post", `/api/docs/${id}/next`, { doc_type: docType }),
  /** A subject and body for the person to send themselves. Nothing is sent. */
  emailDraft: (id: number) =>
    send<{ to: string; subject: string; body: string }>("post", `/api/docs/${id}/email-draft`),
  markSent: (id: number) => send<void>("post", `/api/docs/${id}/sent`),
  /** 0 takes the account off. Allowed after issue. */
  setPayAccount: (id: number, paymentMethodId: number) =>
    send<DocumentRow>("put", `/api/docs/${id}/pay-account`, { payment_method_id: paymentMethodId }),
  calculate: (body: { tax_status: number; discount?: string; items: DocumentItem[] }) =>
    send<DocumentTotals>("post", "/api/docs/calculate", body),
  contacts: (search: string, side?: "customer" | "vendor") =>
    get<{ items: BillingContact[]; total: number }>("/api/docs/contacts", { search, side, limit: 30 }),
  products: (search: string) => get<{ items: Product[] }>("/api/docs/products", { search }),
};

// --- Registers: contacts, products, payment methods ---------------------------

export type BillingContactBody = Omit<BillingContact, "id" | "created_at" | "lead_id"> & { lead_id?: number | null };
export type ProductBody = Omit<Product, "id">;
export type PaymentMethodBody = Omit<PaymentMethod, "id">;

export const registers = {
  contacts: (filters: { search?: string; side?: string; lead_id?: number; page?: number; limit?: number }) =>
    get<{ items: BillingContact[]; total: number }>("/api/docs/contacts", filters),
  contact: (id: number) => get<BillingContact>(`/api/docs/contacts/${id}`),
  contactFromLead: (leadId: number) => get<BillingContact>("/api/docs/contacts/from-lead", { lead_id: leadId }),
  createContact: (body: BillingContactBody) => send<BillingContact>("post", "/api/docs/contacts", body),
  updateContact: (id: number, body: BillingContactBody) => send<BillingContact>("put", `/api/docs/contacts/${id}`, body),
  deleteContact: (id: number) => send<void>("delete", `/api/docs/contacts/${id}`),

  products: (all = false) => get<{ items: Product[] }>("/api/docs/products", { all: all ? 1 : undefined }),
  createProduct: (body: ProductBody) => send<Product>("post", "/api/docs/products", body),
  updateProduct: (id: number, body: ProductBody) => send<Product>("put", `/api/docs/products/${id}`, body),

  paymentMethods: (all = false) => get<{ items: PaymentMethod[] }>("/api/docs/payment-methods", { all: all ? 1 : undefined }),
  createPaymentMethod: (body: PaymentMethodBody) => send<PaymentMethod>("post", "/api/docs/payment-methods", body),
  updatePaymentMethod: (id: number, body: PaymentMethodBody) =>
    send<PaymentMethod>("put", `/api/docs/payment-methods/${id}`, body),
};

// --- Payments (admin) ------------------------------------------------------------

export interface PaymentBody {
  payment_date: string;
  payment_method_id: number;
  received_amount: string;
  withholding_amount: string;
  note?: string;
  issue_receipt: boolean;
}

export interface ExpenseRow extends DocumentRow {
  paid: string;
  outstanding: string;
  claimable: boolean;
}

export const expenses = {
  list: (filters: { view?: "unpaid" | "no_tax_invoice"; month?: string }) =>
    get<{
      items: ExpenseRow[];
      sums: { net: string; vat: string; vat_claimable: string; vat_not_claimable: string; withholding: string; outstanding: string };
    }>("/api/docs/expenses", filters),
};

export const payments = {
  record: (documentId: number, body: PaymentBody) =>
    confirmingFiled((q) => send<Payment>("post", `/api/docs/${documentId}/payments${q}`, body)),
  list: (filters: { wht_cert?: string; month?: string; page?: number; direction?: "in" | "out" }) =>
    get<{ items: Payment[]; total: number; page_sums: { received: string; withholding: string; settled: string } }>(
      "/api/docs/payments",
      filters,
    ),
  void: (id: number, reason: string) =>
    confirmingFiled((q) => send<Payment>("post", `/api/docs/payments/${id}/void${q}`, { reason })),
  issueReceipt: (id: number) => confirmingFiled((q) => send<Payment>("post", `/api/docs/payments/${id}/receipt${q}`)),
  /** Needs the certificate file attached first (owner_type payment_wht). */
  whtCertReceived: (id: number) => send<Payment>("post", `/api/docs/payments/${id}/wht-cert`),
};

// --- Finance overview (admin) ------------------------------------------------------

export const finance = {
  overview: (month: string) => get<FinanceOverview>("/api/docs/finance", { month }),
  /** The month's zip for the accounting firm: VAT reports, withholding lists, PEAK-ordered CSVs, evidence. */
  exportMonth: async (month: string): Promise<void> => {
    try {
      const response = await api.get<Blob>("/api/docs/finance/export", { params: { month }, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `odh-accounting-${month}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      throw toApiError(error);
    }
  },
};

// --- Working with the accounting firm (admin) ---------------------------------------

export const accounting = {
  overview: () => get<AccountingOverview>("/api/docs/accounting"),
  /** The message asking the firm for these 50 ทวิ was sent. */
  whtRequested: (paymentIds: number[]) =>
    send<{ marked: number }>("post", "/api/docs/accounting/wht-requested", { payment_ids: paymentIds }),
  taxSent: (filingId: number) => send<TaxFiling>("post", `/api/docs/tax/filings/${filingId}/sent`),
  taxDue: (filingId: number, amount: string) => send<TaxFiling>("post", `/api/docs/tax/filings/${filingId}/due`, { amount }),
};

// --- Monthly tax (admin) -----------------------------------------------------------

export const tax = {
  month: (month: string) => get<TaxMonth>("/api/docs/tax", { month }),
  due: () => get<{ items: TaxDue[] }>("/api/docs/tax/due"),
  saveSettings: (body: { first_period?: string; opening_vat_credit?: string; efiling_extra_days?: number }) =>
    send<TaxSettings>("put", "/api/docs/tax/settings", body),
  /** The row for a form and month, created if needed, so the receipt can be attached. */
  open: (form: TaxForm, month: string) => send<TaxFiling>("post", "/api/docs/tax/filings", { form, month }),
  /** Needs the Revenue Department's receipt attached first (owner_type tax_filing). */
  file: (id: number, body: { paid_amount: string; paid_date: string; reference: string; note: string }) =>
    send<TaxFiling>("post", `/api/docs/tax/filings/${id}/file`, body),
  reopen: (id: number, reason: string) => send<TaxFiling>("post", `/api/docs/tax/filings/${id}/reopen`, { reason }),
};
