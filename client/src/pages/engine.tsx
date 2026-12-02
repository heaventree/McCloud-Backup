import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

const get = (u: string) => fetch(u, { credentials: "include" }).then((r) => r.json());
const fmt = (n?: number | null) => (n == null ? "-" : n > 1e9 ? (n / 1e9).toFixed(2) + " GB" : (n / 1e6).toFixed(1) + " MB");
const badge = (s: string) => ({ ok: "#16a34a", completed: "#16a34a", stale: "#d97706", in_progress: "#2563eb", never: "#6b7280", failed: "#dc2626" } as any)[s] || "#6b7280";

export default function Engine() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["eng-status"], queryFn: () => get("/api/engine/status"), refetchInterval: 15000 });
  const runs = useQuery({ queryKey: ["eng-runs"], queryFn: () => get("/api/engine/runs?limit=25"), refetchInterval: 10000 });
  const dests = useQuery({ queryKey: ["eng-dests"], queryFn: () => get("/api/engine/destinations") });
  const [msg, setMsg] = useState("");
  const [pw, setPw] = useState({ current: "", next: "" });

  const run = useMutation({
    mutationFn: async (siteId: number) => {
      const d = (dests.data || []).find((x: any) => x.enabled);
      if (!d) throw new Error("No destination configured");
      const r: any = await apiRequest("POST", "/api/engine/runs", { siteId, providerId: d.id });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
    },
    onSuccess: () => { setMsg("Backup started"); qc.invalidateQueries({ queryKey: ["eng-runs"] }); },
    onError: (e: any) => setMsg(e.message),
  });

  const changePw = async () => {
    const r: any = await apiRequest("POST", "/api/engine/password", { current: pw.current, next: pw.next });
    const j = await r.json();
    setMsg(j.ok ? "Password changed" : j.error || "Failed");
    if (j.ok) setPw({ current: "", next: "" });
  };

  const sites = status.data || [];
  const card: any = { background: "#fff", border: "1px solid #e5e7eb", borderRadius: 8, padding: 16, marginBottom: 16 };
  const th: any = { textAlign: "left", padding: "6px 8px", fontSize: 12, color: "#6b7280" };
  const td: any = { padding: "6px 8px", fontSize: 14, borderTop: "1px solid #f1f5f9" };

  return (
    <div style={{ padding: 24, maxWidth: 1100 }}>
      <h1 style={{ fontSize: 24, fontWeight: 600, marginBottom: 16 }}>McCloud Backup</h1>
      {msg && <div style={{ ...card, background: "#f8fafc" }}>{msg}</div>}

      <div style={card}>
        <h2 style={{ fontWeight: 600, marginBottom: 8 }}>Sites</h2>
        <table style={{ width: "100%" }}><thead><tr><th style={th}>Site</th><th style={th}>Method</th><th style={th}>Last verified</th><th style={th}>Age</th><th style={th}>State</th><th style={th}></th></tr></thead>
          <tbody>{sites.map((s: any) => (
            <tr key={s.siteId}><td style={td}>{s.name}</td><td style={td}>{s.agent}</td>
              <td style={td}>{s.lastVerified ? new Date(s.lastVerified).toLocaleString() : "-"}</td>
              <td style={td}>{s.ageHours == null ? "-" : s.ageHours + "h"}</td>
              <td style={td}><span style={{ color: badge(s.state), fontWeight: 600 }}>{s.state}</span></td>
              <td style={td}><button disabled={run.isPending} onClick={() => run.mutate(s.siteId)} style={{ padding: "4px 10px", border: "1px solid #cbd5e1", borderRadius: 6 }}>Back up now</button></td></tr>))}
            {!sites.length && <tr><td style={td} colSpan={6}>No sites yet. Add them through the MCP (add_site).</td></tr>}</tbody></table>
      </div>

      <div style={card}>
        <h2 style={{ fontWeight: 600, marginBottom: 8 }}>Recent runs</h2>
        <table style={{ width: "100%" }}><thead><tr><th style={th}>#</th><th style={th}>Site</th><th style={th}>Status</th><th style={th}>Size</th><th style={th}>Finished</th><th style={th}>Error</th></tr></thead>
          <tbody>{(runs.data || []).map((r: any) => (
            <tr key={r.id}><td style={td}>{r.id}</td><td style={td}>{r.siteId}</td>
              <td style={td}><span style={{ color: badge(r.status), fontWeight: 600 }}>{r.status}</span></td>
              <td style={td}>{fmt(r.sizeBytes)}</td>
              <td style={td}>{r.completedAt ? new Date(r.completedAt).toLocaleString() : "-"}</td>
              <td style={{ ...td, color: "#dc2626", maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis" }}>{r.error || ""}</td></tr>))}</tbody></table>
      </div>

      <div style={card}>
        <h2 style={{ fontWeight: 600, marginBottom: 8 }}>Destinations</h2>
        {(dests.data || []).map((d: any) => <div key={d.id} style={{ fontSize: 14 }}>{d.name} <span style={{ color: "#6b7280" }}>({d.type}{d.bucket ? ", " + d.bucket : ""})</span></div>)}
      </div>

      <div style={card}>
        <h2 style={{ fontWeight: 600, marginBottom: 8 }}>Change password</h2>
        <input type="password" autoComplete="current-password" placeholder="Current" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} style={{ border: "1px solid #cbd5e1", padding: 6, marginRight: 8, borderRadius: 6 }} />
        <input type="password" autoComplete="new-password" placeholder="New (12+ chars)" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} style={{ border: "1px solid #cbd5e1", padding: 6, marginRight: 8, borderRadius: 6 }} />
        <button onClick={changePw} style={{ padding: "6px 12px", border: "1px solid #cbd5e1", borderRadius: 6 }}>Change</button>
      </div>
    </div>
  );
}
