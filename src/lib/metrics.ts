import type { ConversationCase, OpsMetrics } from './types';
import { getAppConfig } from './config';

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return Number(val.toFixed(1));
}

export function computeMetrics(cases: ConversationCase[]): OpsMetrics {
  const cfg = getAppConfig();
  const total = cases.length;

  const contacted = cases.filter((c) => c.messages.some((m) => m.role === 'agent' || m.role === 'operator')).length;
  const resolved = cases.filter((c) =>
    ['RESOLVED_REATTEMPT', 'RESOLVED_ADDRESS', 'RESOLVED_PREPAID', 'RESOLVED_RTO', 'OPTED_OUT', 'CLOSED_POLITELY'].includes(
      c.status,
    ),
  );
  const tmsConfirmed = cases.filter((c) => c.tms_action_confirmed);

  const breakdown = {
    reattempt: cases.filter((c) => c.status === 'RESOLVED_REATTEMPT').length,
    address_update: cases.filter((c) => c.status === 'RESOLVED_ADDRESS').length,
    prepaid: cases.filter((c) => c.status === 'RESOLVED_PREPAID').length,
    rto: cases.filter((c) => c.status === 'RESOLVED_RTO').length,
  };

  // Distinguish TMS-confirmed actions from ACTUAL final delivery outcomes!
  const withFinalOutcome = cases.filter((c) => c.final_delivery_status === 'DELIVERED' || c.final_delivery_status === 'RTO');
  const deliveryDataAvailable = withFinalOutcome.length > 0;
  const rescuedCount = deliveryDataAvailable
    ? withFinalOutcome.filter((c) => c.final_delivery_status === 'DELIVERED').length
    : null;
  const rtoFinalCount = deliveryDataAvailable
    ? withFinalOutcome.filter((c) => c.final_delivery_status === 'RTO').length
    : null;

  const resolveMinutes = resolved
    .filter((c) => c.resolved_at && c.created_at)
    .map((c) => Math.max(0, (Date.parse(c.resolved_at!) - Date.parse(c.created_at)) / 60_000));

  const totalCost = Number(cases.reduce((acc, c) => acc + (c.estimated_cost_inr || 0), 0).toFixed(2));
  const tmsRescuedCandidates = breakdown.reattempt + breakdown.address_update + breakdown.prepaid;

  const byReason: Record<string, number> = {};
  const byLanguage: Record<string, number> = {};
  for (const c of cases) {
    byReason[c.reason_code] = (byReason[c.reason_code] || 0) + 1;
    byLanguage[c.language] = (byLanguage[c.language] || 0) + 1;
  }

  return {
    total_cases: total,
    contacted_count: contacted,
    contacted_pct: total > 0 ? Number(((contacted / total) * 100).toFixed(1)) : null,
    resolved_count: resolved.length,
    resolved_pct: total > 0 ? Number(((resolved.length / total) * 100).toFixed(1)) : null,
    tms_confirmed_count: tmsConfirmed.length,
    tms_confirmed_breakdown: breakdown,
    rescued_count: rescuedCount,
    rescued_pct:
      deliveryDataAvailable && withFinalOutcome.length > 0 && rescuedCount !== null
        ? Number(((rescuedCount / withFinalOutcome.length) * 100).toFixed(1))
        : null,
    rto_final_count: rtoFinalCount,
    rto_rate_pct:
      deliveryDataAvailable && withFinalOutcome.length > 0 && rtoFinalCount !== null
        ? Number(((rtoFinalCount / withFinalOutcome.length) * 100).toFixed(1))
        : null,
    delivery_data_available: deliveryDataAvailable,
    delivery_data_note: deliveryDataAvailable
      ? `Computed from ${withFinalOutcome.length} shipments with final delivery POD status.`
      : 'Unavailable — TMS sandbox does not emit final delivery/POD outcomes. TMS-confirmed actions are tracked separately above.',
    opted_out_count: cases.filter((c) => c.opted_out).length,
    needs_attention_count: cases.filter((c) =>
      ['NEEDS_ATTENTION', 'HANDED_TO_OPS', 'ACTION_UNCERTAIN'].includes(c.status),
    ).length,
    action_uncertain_count: cases.filter((c) => c.status === 'ACTION_UNCERTAIN').length,
    human_takeover_count: cases.filter((c) => c.human_takeover).length,
    handed_to_ops_count: cases.filter((c) => c.status === 'HANDED_TO_OPS').length,
    median_time_to_resolve_minutes: median(resolveMinutes),
    avg_time_to_resolve_minutes:
      resolveMinutes.length > 0
        ? Number((resolveMinutes.reduce((a, b) => a + b, 0) / resolveMinutes.length).toFixed(1))
        : null,
    total_estimated_cost_inr: totalCost,
    cost_per_tms_resolved_inr:
      tmsRescuedCandidates > 0 ? Number((totalCost / tmsRescuedCandidates).toFixed(2)) : null,
    cost_per_rescued_inr:
      rescuedCount && rescuedCount > 0 ? Number((totalCost / rescuedCount).toFixed(2)) : null,
    cost_assumptions: {
      whatsapp_msg_inr: cfg.estWhatsappMsgCostInr,
      infra_per_case_inr: cfg.estInfraPerCaseInr,
      llm_mode:
        cfg.geminiApiKey
          ? `gemini:${cfg.geminiModel} (fallback only, PII-masked)`
          : cfg.openaiApiKey
            ? `openai:${cfg.openaiModel} (fallback only, PII-masked)`
            : 'deterministic (₹0.00 LLM token cost)',
    },
    by_reason: byReason,
    by_language: byLanguage,
    definitions: {
      contacted: 'Cases with ≥1 outbound agent or operator message.',
      resolved: 'Cases reaching a terminal conversation state (TMS-confirmed action, opted out, or closed politely).',
      tms_confirmed: 'Cases where the TMS returned HTTP 200 (or reconciled via GET /v1/shipments/{awb}) for reattempt, address, prepaid, or RTO.',
      rescued_pct: 'Delivered shipments ÷ shipments with final POD status. Shown as Unavailable when final delivery data is absent — never fabricated from reattempt bookings.',
      time_to_resolve: 'Minutes from conversation creation to terminal resolution timestamp.',
      cost_per_tms_resolved: 'Estimated infra + outbound message + LLM token cost ÷ TMS-confirmed non-RTO actions.',
    },
  };
}
