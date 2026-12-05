import { checkInstallation } from '../asset/custody.mjs';
import { auditAll, staff } from '../asset/sites.mjs';
import { bulletinStatus, eligibleFrame, packetOf } from '../bulletin/desk.mjs';
import { checkPacket, verifyFrame } from '../bulletin/verify.mjs';
import { own, requireValue } from '../../lib/shape.mjs';

function noteProblem(problems, section, id, visit) {
  try {
    visit();
  } catch (error) {
    if (!error.code) throw error;
    problems.push({ section, id, code: error.code });
  }
}

function verifyInstall(state, install, problems) {
  noteProblem(problems, 'installation', install.id, () => {
    checkInstallation(state, install);
    const frames = state.frames[install.id];
    requireValue(frames, 'frame_table', '缺少观测序号表');
    const ordered = Object.values(frames).sort((a, b) => a.position - b.position);
    let lastAt = null;
    let head = 0;
    for (const row of ordered) {
      requireValue(row.installation === install.id && row.site === install.site, 'frame_owner', '读数归属不同');
      const openDispute = row.dispute && own(state.disputes, row.dispute)?.status === 'open';
      if (row.position === head + 1 && (row.phase !== 'pending' || openDispute === false)) head = row.position;
      requireValue(row.position > install.head || row.phase !== 'pending', 'pending_before_head', '已收前缀内仍有待定读数');
      requireValue(row.position <= install.head || row.phase !== 'accepted' || openDispute,
        'accepted_after_gap', '断序外出现正式收录读数');
      if (row.phase === 'accepted') {
        requireValue(lastAt === null || row.observed >= lastAt, 'observed_order', '已收录的现场时间倒退');
        lastAt = row.observed;
      }
    }
    requireValue(head === install.head && lastAt === install.highestObservation,
      'head_progress', '前缀或已收录观测末尾不匹配');
    for (const row of ordered) {
      noteProblem(problems, 'reading', install.id + ':' + row.position, () => verifyFrame(state, row));
    }
  });
}

function verifyPublications(state, actor, problems) {
  for (const bulletin of Object.values(state.bulletins)) {
    noteProblem(problems, 'bulletin', bulletin.id, () => {
      if (bulletin.published) checkPacket(state, actor, { packet: packetOf(bulletin) });
      if (bulletinStatus(bulletin) === 'published') {
        requireValue(bulletin.items.every((ref) =>
          eligibleFrame(state, state.frames[ref.installation]?.[ref.position]) === 'eligible'),
        'bulletin_unsupported', '简报仍引用不合格读数');
      }
      if (bulletin.predecessor && bulletin.published) {
        const former = own(state.bulletins, bulletin.predecessor);
        requireValue(former?.supersession?.by === bulletin.id, 'bulletin_lineage', '更正未指向真实旧版');
      }
    });
  }
  for (const receipt of Object.values(state.receipts)) {
    noteProblem(problems, 'receipt', receipt.id, () => {
      const bulletin = own(state.bulletins, receipt.bulletin);
      requireValue(bulletin?.published && receipt.at >= bulletin.published.at && receipt.seal === bulletin.seal &&
        (!receipt.closed || receipt.closed.at >= receipt.at), 'receipt_lineage', '签收与已发行记录不符');
      staff(state, receipt.actor, 'receiver', bulletin.site);
    });
  }
}

function verifyDisputes(state, problems) {
  for (const dispute of Object.values(state.disputes ?? {})) {
    noteProblem(problems, 'dispute', dispute.key, () => {
      const install = own(state.installations, dispute.installation);
      const row = state.frames[dispute.installation]?.[dispute.position];
      requireValue(install && row, 'dispute_target', '争议没有对应的安装和序号材料');
      const digests = new Set(dispute.candidates.map((entry) => entry.digest));
      requireValue(digests.size === 2 && digests.has(dispute.first.digest) && digests.has(dispute.second.digest),
        'dispute_evidence', '争议候选证据不完整');
      requireValue(dispute.candidates.every((entry) => own(state.batches, entry.batch)),
        'dispute_batch', '争议候选缺少原交送回证');
      if (dispute.status === 'open') {
        requireValue(row.dispute === dispute.key, 'dispute_link', '未决争议没有挂在当前序号材料上');
        requireValue(row.phase === 'pending' || row.phase === 'accepted', 'dispute_phase', '未决争议的材料状态不符');
      } else {
        const decision = dispute.resolution?.decision;
        requireValue(['first', 'second', 'neither'].includes(decision), 'dispute_resolution', '争议裁定结果无效');
        if (decision === 'first') requireValue(row.dispute === undefined && row.phase === 'accepted',
          'dispute_resolution', '第一份获认定后材料状态不符');
        if (decision === 'second') requireValue(row.dispute === dispute.key && row.digest === dispute.second.digest &&
          row.phase === 'accepted', 'dispute_resolution', '另一份获认定后材料没有正式替换');
        if (decision === 'neither') requireValue(row.dispute === dispute.key && row.phase === 'quarantined' &&
          row.quality === 'dispute-rejected', 'dispute_resolution', '两份均不具资格时材料没有隔离');
      }
    });
  }
}

export function verifyState(state, actor) {
  auditAll(state, actor);
  const problems = [];
  for (const install of Object.values(state.installations)) verifyInstall(state, install, problems);
  verifyDisputes(state, problems);
  verifyPublications(state, actor, problems);
  return { status: problems.length ? 'inconsistent' : 'consistent', problems,
    installations: Object.keys(state.installations).length, bulletins: Object.keys(state.bulletins).length };
}
