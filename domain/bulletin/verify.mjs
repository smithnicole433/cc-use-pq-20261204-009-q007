import { checkEnvelope } from '../../lib/proof.mjs';
import { canonical, hash, object, own, requireValue, time } from '../../lib/shape.mjs';
import { installationOf } from '../asset/installations.mjs';
import { keyOf } from '../asset/keys.mjs';
import { staff } from '../asset/sites.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { position } from '../transport/receive.mjs';
import { bulletinOf, bulletinStatus, packetOf } from './desk.mjs';

export function codeForReceipt(bulletin, consumer) {
  return bulletin + ':' + consumer;
}

export function verifyFrame(state, frame) {
  const install = installationOf(state, frame.installation);
  const gateway = keyOf(state, frame.gateway);
  const batch = own(state.batches, frame.batch);
  requireValue(batch && batch.gateway === gateway.id && batch.site === install.site &&
    hash(batch.packet) === batch.digest, 'archive_batch', '原采集柜交送记录不匹配');
  const body = checkEnvelope(batch.packet, 'transport', gateway.id, gateway.pub);
  const reading = checkEnvelope(frame.signed, 'reading', install.id, install.pub);
  requireValue(reading.instrument === install.instrument && reading.installation === install.id &&
    reading.site === install.site && reading.gateway === gateway.id && reading.channel === install.channel &&
    reading.position === frame.position && time(reading.observed) === frame.observed && reading.value === frame.value &&
    hash(frame.signed) === frame.digest && body.frames.some((entry) => hash(entry) === frame.digest),
  'archive_reading', '仪器现场签名和实收读数不一致');
  if (frame.calibration && frame.quality === 'eligible') {
    const cal = calibrationOf(state, frame.calibration);
    requireValue(cal.installation === install.id && frame.observed >= cal.starts && frame.observed < cal.ends &&
      frame.corrected === frame.value + cal.offset &&
      (frame.corrected >= cal.lower && frame.corrected <= cal.upper),
    'archive_calibration', '现有读数和原校准来源不一致');
  }
  return { installation: install.id, position: frame.position, gateway: gateway.id,
    signedBy: install.fingerprint, digest: frame.digest, batch: batch.batch };
}

export function checkPacket(state, actor, raw) {
  object(raw, ['packet']);
  object(raw.packet, ['id', 'published', 'seal', 'scope']);
  const bulletin = bulletinOf(state, raw.packet.id);
  staff(state, actor, ['auditor', 'receiver'], bulletin.site);
  requireValue(hash(raw.packet.scope) === raw.packet.seal && canonical(raw.packet) === canonical(packetOf(bulletin)), 'bulletin_archive', '简报材料与签发件不符');
  const verified = bulletin.items.map((item) => {
    const frame = position(state, item.installation, item.position);
    requireValue(frame, 'bulletin_archive', '简报引用与原收录内容不一致');
    const dispute = frame.dispute ? own(state.disputes, frame.dispute) : undefined;
    if (frame.phase === 'quarantined' && dispute?.status === 'decided' &&
      dispute.resolution?.decision === 'neither' && frame.digest === dispute.first.digest &&
      item.digest === dispute.first.digest) {
      // 两份均被认定不具资格：原发布件保留可核验性，但材料已隔离、通报受限。
      return verifyFrame(state, frame);
    }
    if (frame.digest !== item.digest) {
      // 争议裁定以另一份材料替换后，原发布件仍须可核验，并保留当初采了哪一份的追溯。
      requireValue(frame.phase === 'accepted' && dispute?.status === 'decided' &&
        dispute.resolution?.decision === 'second' &&
        frame.digest === dispute.second.digest && item.digest === dispute.first.digest,
      'bulletin_archive', '简报引用与原收录内容不一致');
      return verifyFrame(state, frame);
    }
    requireValue(frame.phase === 'accepted' && frame.observed === item.observed && frame.gateway === item.gateway &&
      frame.calibration === item.calibration && frame.corrected === item.corrected,
    'bulletin_archive', '简报引用与原收录内容不一致');
    return verifyFrame(state, frame);
  });
  const status = bulletinStatus(bulletin);
  return { bulletin: bulletin.id, seal: bulletin.seal, authentic: true, current: status === 'published',
    status, sources: verified };
}
