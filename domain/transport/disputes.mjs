import { checkEnvelope } from '../../lib/proof.mjs';
import { choice, hash, id, integer, note, object, own, requireValue, disputeRef } from '../../lib/shape.mjs';
import { installationOf } from '../asset/installations.mjs';
import { keyOf } from '../asset/keys.mjs';
import { staff } from '../asset/sites.mjs';
import { assessReading } from '../quality/calibration.mjs';
import { promote } from './receive.mjs';
import { eligibleFrame, restrictBulletins } from '../bulletin/desk.mjs';

export function disputeKey(installation, position) {
  return installation + ':' + position;
}

function bindingMatches(install, body, gateway, site) {
  return install.instrument === body.instrument && install.site === body.site && body.site === site.id &&
    install.channel === body.channel && body.gateway === gateway.id;
}

// 冲突材料必须通过原本来源核验，且确实指向同一安装、同一序号，才有资格进入争议。
function checkChallenge(state, candidate, gateway, sent, now, site) {
  const install = installationOf(state, candidate.installation);
  const { raw, body, observed } = candidate;
  requireValue(bindingMatches(install, body, gateway, site), 'observation_binding', '观测未指向原安装与采集柜');
  requireValue(install.starts <= observed && observed <= sent && now - observed <= site.maxDelay,
    'observed_time', '观测时间和有效接收窗口不符');
  keyOf(state, gateway.id);
  checkEnvelope(raw, 'reading', install.id, install.pub);
  return install;
}

function factFor(dispute, ctx, actor) {
  return { kind: 'dispute', reference: dispute.key, at: ctx.now, actor };
}

// 接收台正式受理同一序号的不同材料：只登记通过原来源核验的候选，重复交来同一份候选不新增证据。
export function openDispute(state, actor, ctx, site, gateway, sent, now, incumbent, candidate, digestValue) {
  const install = checkChallenge(state, candidate, gateway, sent, now, site);
  requireValue(install.id === incumbent.installation && candidate.position === incumbent.position,
    'position_conflict', '观测序号已由不同材料占用');
  const key = disputeKey(install.id, candidate.position);
  const existing = own(state.disputes, key);
  if (existing) {
    const known = new Set([existing.first.digest, existing.second.digest]);
    requireValue(known.has(digestValue), 'position_conflict', '该序号争议已存在第三份材料，不能并入现有争议');
    const repeat = existing.candidates.some((row) => row.digest === digestValue && row.gateway === gateway.id);
    if (!repeat) {
      existing.candidates.push({ digest: digestValue, gateway: gateway.id, batch: ctx.id, at: ctx.now });
    }
    const batch = own(state.batches, ctx.id);
    if (batch && !batch.disputeRefs.some((row) => row.key === key && row.digest === digestValue)) {
      batch.disputeRefs.push({ key, digest: digestValue });
    }
    return { dispute: key, opened: false, candidates: existing.candidates.length, affected: [] };
  }
  requireValue(incumbent.phase === 'accepted' || incumbent.phase === 'pending',
    'position_conflict', '该序号材料已作隔离处理，不能再开立证据争议');
  const firstBatch = own(state.batches, incumbent.batch);
  const dispute = {
    id: ctx.id, key, installation: install.id, position: candidate.position, site: site.id,
    opened: ctx.now, actor, status: 'open', resolution: null, restricted: [],
    first: { digest: incumbent.digest, batch: incumbent.batch, gateway: incumbent.gateway },
    second: { digest: digestValue, batch: ctx.id, gateway: gateway.id },
    candidates: [
      { digest: incumbent.digest, gateway: incumbent.gateway, batch: incumbent.batch, at: firstBatch?.received ?? ctx.now },
      { digest: digestValue, gateway: gateway.id, batch: ctx.id, at: ctx.now },
    ],
  };
  state.disputes[key] = dispute;
  incumbent.dispute = key;
  let affected = [];
  if (incumbent.phase === 'accepted') {
    affected = restrictBulletins(state,
      (row) => row.installation === install.id && row.position === candidate.position, factFor(dispute, ctx, actor));
    dispute.restricted = affected;
  }
  return { dispute: key, opened: true, candidates: 2, affected };
}

function rebuildHighest(state, install) {
  let highest = null;
  for (const row of Object.values(state.frames[install.id])) {
    if (row.phase === 'accepted' && (highest === null || row.observed > highest)) highest = row.observed;
  }
  install.highestObservation = highest;
}

// 原序号材料获独立认定后，解除仅因本争议施加的通报限制；
// 若期间又出现采集柜、仪器或校准等其他资格问题，通报仍须保持受限。
function restoreBulletins(state, dispute) {
  const restored = [];
  for (const bulletinId of dispute.restricted) {
    const bulletin = own(state.bulletins, bulletinId);
    if (bulletin?.invalidated?.kind !== 'dispute' || bulletin.invalidated.reference !== dispute.key) continue;
    const stillSupported = bulletin.items.every(({ installation, position: number }) => {
      const row = own(state.frames[installation], String(number));
      return row && eligibleFrame(state, row) === 'eligible';
    });
    if (stillSupported) {
      bulletin.invalidated = null;
      restored.push(bulletinId);
    }
  }
  return restored.sort();
}

function applyWinner(state, install, dispute, winner, ctx) {
  const row = state.frames[install.id][dispute.position];
  const batch = own(state.batches, winner.batch);
  const signed = batch.packet.body.frames.find((entry) => hash(entry) === winner.digest);
  requireValue(signed, 'archive_reading', '裁定胜出材料找不到原签名观测');
  Object.assign(row, {
    gateway: winner.gateway, observed: Date.parse(signed.body.observed), value: signed.body.value,
    digest: winner.digest, batch: winner.batch, signed, dispute: dispute.key,
    calibration: null, corrected: null, quality: null,
  });
  Object.assign(row, assessReading(state, install, row));
  row.phase = 'accepted';
  rebuildHighest(state, install);
}

// 独立复核人依据现场证明裁定：选择第一份、选择另一份，或认定两份均不具资格。
export function decideDispute(state, actor, raw, ctx) {
  object(raw, ['kind', 'dispute', 'decision', 'note']);
  const dispute = own(state.disputes, disputeRef(raw.dispute));
  requireValue(dispute && dispute.status === 'open', 'dispute_state', '没有尚待裁定的证据争议');
  const install = installationOf(state, dispute.installation);
  staff(state, actor, 'inspector', install.site);
  requireValue(actor !== dispute.actor, 'dispute_review', '证据争议须由未受理该争议的独立复核人裁定');
  const reason = note(raw.note);
  const decision = choice(raw.decision, ['first', 'second', 'neither']);
  const row = state.frames[install.id][dispute.position];
  const wasPending = row.phase === 'pending';
  dispute.status = 'decided';
  let affected = [];
  let restored = [];
  if (decision === 'first') {
    delete row.dispute;
    dispute.resolution = { decision, actor, at: ctx.now, note: reason,
      selected: dispute.first.digest, rejected: dispute.second.digest };
    restored = restoreBulletins(state, dispute);
  } else if (decision === 'second') {
    applyWinner(state, install, dispute, dispute.second, ctx);
    dispute.resolution = { decision, actor, at: ctx.now, note: reason,
      selected: dispute.second.digest, rejected: dispute.first.digest };
    affected = restrictBulletins(state,
      (item) => item.installation === install.id && item.position === dispute.position, factFor(dispute, ctx, actor));
  } else {
    row.phase = 'quarantined';
    row.quality = 'dispute-rejected';
    row.dispute = dispute.key;
    rebuildHighest(state, install);
    dispute.resolution = { decision, actor, at: ctx.now, note: reason, selected: null, rejected: null };
    affected = restrictBulletins(state,
      (item) => item.installation === install.id && item.position === dispute.position, factFor(dispute, ctx, actor));
  }
  if (wasPending) promote(state, install);
  return { dispute: dispute.key, decision, affected, restored, head: install.head };
}

export function disputeList(state, actor, raw) {
  object(raw, ['site'], ['after', 'limit', 'status']);
  const siteId = id(raw.site);
  staff(state, actor, ['inspector', 'receiver', 'publisher', 'auditor'], siteId);
  if (raw.status !== undefined) choice(raw.status, ['open', 'decided']);
  const rows = Object.values(state.disputes).filter((row) => row.site === siteId &&
    (raw.status === undefined || row.status === raw.status))
    .map((row) => ({ id: row.key, ...row }));
  rows.sort((a, b) => (a.id < b.key ? -1 : a.id > b.key ? 1 : 0));
  const limit = integer(raw.limit ?? 30, 1, 100);
  const after = raw.after === undefined ? '' : String(raw.after);
  const picked = rows.filter((row) => row.id > after).slice(0, limit + 1);
  return { site: siteId, items: picked.slice(0, limit), next: picked.length > limit ? picked[limit - 1].id : null };
}
