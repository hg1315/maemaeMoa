// 실행 취소 알림(F8-5): 거래 삭제·모음에서 빼기는 확인 창 대신 화면을 먼저 바꾸고 5초 동안 '실행 취소'를 띄운다.
// 5초가 지나거나, 다른 알림이 덮거나, 창을 닫거나 다른 앱으로 가면 실제로 실행한다(화면을 떠나도 빠지지 않는다).
// 기다리는 일은 화면이 아니라 이 모듈이 들고 있으므로 다른 화면으로 가도 그대로 실행된다.
// 창을 닫을 때는 응답을 기다릴 수 없으므로 keepalive 요청으로 보낸다.

import { toast } from './components.js';

const pending = new Set();

/**
 * apply(): 화면을 먼저 바꾼다. revert(): 실행 취소하거나 서버가 실패했을 때 되돌린다.
 * run({keepalive}): 실제로 서버에 보낸다(Promise).
 */
export function undoable({ message, apply, revert, run, delay = 5000 }) {
  const job = { done: false };
  const fire = async ({ keepalive = false } = {}) => {
    if (job.done) return;
    job.done = true;
    pending.delete(job);
    try {
      await run({ keepalive });
    } catch (err) {
      revert();
      toast(`실행하지 못해 되돌렸습니다. ${err.message}`);
    }
  };
  job.fire = fire;
  pending.add(job);
  apply();
  toast(message, {
    duration: delay,
    action: {
      label: '실행 취소',
      onClick: () => {
        if (job.done) return;
        job.done = true;
        pending.delete(job);
        revert();
        toast('되돌렸습니다.');
      },
    },
    onExpire: () => fire(),
  });
}

/** 기다리는 일을 모두 지금 실행한다(창을 닫거나 숨길 때). */
export function flushUndoable() {
  for (const job of [...pending]) job.fire({ keepalive: true });
}

window.addEventListener('pagehide', flushUndoable);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushUndoable();
});
