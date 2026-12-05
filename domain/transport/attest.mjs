import { checkEnvelope } from '../../lib/proof.mjs';
import { hash, lookup, object, own, requireValue, time } from '../../lib/shape.mjs';
import { installationOf } from '../asset/installations.mjs';
import { keyOf } from '../asset/keys.mjs';
import { staff } from '../asset/sites.mjs';
import { position } from './receive.mjs';
import { eligibleFrame } from '../bulletin/desk.mjs';

export function attestBatch(state, actor, raw) {
  object(raw, ['batch']);
  const record = lookup(state.batches, raw.batch, 'batch', '正式交送');
  staff(state, actor, 'auditor', record.site);
  const gateway = keyOf(state, record.gateway);
  const material = checkEnvelope(record.packet, 'transport', gateway.id, gateway.pub);
  requireValue(gateway.site === record.site && record.site === material.site && record.batch === material.id &&
    hash(record.packet) === record.digest && time(material.sent) <= record.received &&
    gateway.starts <= record.received && record.received < gateway.ends,
  'batch_binding', '原交送与身份、地点或时间不符');
  const outcomes = [];
  for (const signed of material.frames) {
    const install = installationOf(state, signed.body.installation);
    const reading = checkEnvelope(signed, 'reading', install.id, install.pub);
    const prior = position(state, install.id, reading.position);
    const digestValue = hash(signed);
    requireValue(prior && prior.site === record.site && prior.gateway === gateway.id &&
      install.site === record.site && install.instrument === reading.instrument,
    'batch_member', '交送材料与真实收录记录不同');
    let disputeEntry = null;
    if (prior.digest !== digestValue) {
      const dispute = own(state.disputes, install.id + ':' + reading.position);
      const carried = record.disputeRefs?.some((row) => row.key === dispute?.key && row.digest === digestValue);
      const candidate = dispute?.candidates.some((row) => row.digest === digestValue &&
        (row.batch === record.batch || carried));
      disputeEntry = candidate ? dispute.key : null;
      requireValue(disputeEntry, 'batch_member', '交送材料与真实收录记录不同');
    }
    outcomes.push({ installation: install.id, position: reading.position, firstReceipt: prior.batch,
      duplicateAtReceipt: prior.batch !== record.batch && !disputeEntry, dispute: disputeEntry,
      phase: prior.phase, disposition: eligibleFrame(state, prior) });
  }
  const disputeCount = outcomes.filter((row) => row.dispute).length;
  requireValue(record.saved.length + record.duplicates + disputeCount === outcomes.length &&
    record.duplicates === outcomes.filter((row) => row.duplicateAtReceipt).length &&
    disputeCount === (record.disputes.length + record.disputeRefs.length) &&
    record.saved.every((entry) => outcomes.some((row) => !row.duplicateAtReceipt && !row.dispute &&
      row.installation === entry.installation && row.position === entry.position)),
  'batch_count', '原接收回证的条目数或重复记录不一致');
  return { batch: record.batch, gateway: gateway.id, gatewayFingerprint: gateway.fingerprint,
    withdrawnAt: gateway.withdrawal?.at ?? null, site: record.site, evidence: record.digest, outcomes, verified: true };
}
