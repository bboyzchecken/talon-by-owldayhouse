"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Panel, Select } from "@/components/odh";
import { ApiError, documents, registers } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { DocumentRow } from "@/lib/types";

/** The account a quotation or invoice asks to be paid into. It may be chosen after issue. */
export function PayAccountPanel({ doc }: { doc: DocumentRow }) {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const methods = useQuery({ queryKey: ["registers", "payment-methods", "active"], queryFn: () => registers.paymentMethods(false) });
  const save = useMutation({
    mutationFn: (methodId: number) => documents.setPayAccount(doc.id, methodId),
    onSuccess: async () => {
      setError("");
      await queryClient.invalidateQueries({ queryKey: ["docs"] });
    },
    onError: (caught) => setError((caught as ApiError).body?.error ?? (caught as Error).message),
    meta: { success: "บันทึกบัญชีรับชำระแล้ว" },
  });

  const accounts = (methods.data?.items ?? []).filter((m) => m.method_type !== 1);
  const listed = accounts.some((m) => m.id === doc.pay_method_id);

  return (
    <Panel title="บัญชีรับชำระในเอกสาร">
      <div className="space-y-2 p-4 font-body text-sm sm:p-5">
        <Select
          value={doc.pay_method_id ?? 0}
          disabled={save.isPending}
          onChange={(e) => save.mutate(Number(e.target.value))}
          aria-label="บัญชีรับชำระที่พิมพ์ในเอกสาร"
        >
          <option value={0}>ไม่พิมพ์ส่วนการชำระเงิน</option>
          {doc.pay_method_id && !listed ? <option value={doc.pay_method_id}>{doc.pay_bank_name} (ปิดการใช้แล้ว)</option> : null}
          {accounts.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.account_no ? ` · ${m.account_no}` : ""}
            </option>
          ))}
        </Select>
        {doc.pay_account_no ? (
          <p className="text-muted-foreground">
            พิมพ์เป็น: {doc.pay_bank_name} · {doc.pay_account_name} · {doc.pay_account_no}
          </p>
        ) : null}
        {error ? <Alert tone="stop">{error}</Alert> : null}
        {isAdmin ? (
          <Link className="inline-block font-display font-semibold text-primary underline" href="/docs/payment-methods/">
            เพิ่มหรือแก้บัญชี
          </Link>
        ) : (
          <p className="text-muted-foreground">ถ้าไม่มีบัญชีที่ต้องการ ให้แอดมินเพิ่มในช่องทางรับเงิน</p>
        )}
      </div>
    </Panel>
  );
}
