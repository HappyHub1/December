// Click the page to allow audio, then run in the browser console as a mod and call
// await testPip('https://…/clip.mp4') with a seekable video. This exercises
// incoming commands locally without posting anything to channel chat.
async function testPip(url) {
  const check = (ok, label) => {
    if (!ok) throw new Error('PiP test failed: ' + label);
  };
  const video = () => document.querySelector('.c-pip video');
  const receive = (msg, username = CLIENT.name, time = Date.now()) =>
    CustomTextTriggers.handleChatMessage({ msg, username, time, meta: {} });
  const waitFor = (player, event) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out: ' + event)), 15000);
    player.addEventListener(event, () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    player.addEventListener('error', () => {
      clearTimeout(timer);
      reject(player.error);
    }, { once: true });
  });

  check(CustomTextTriggers.isMod(CLIENT.name), 'requires a mod');
  check(PipEffect.enabled && !video(), 'enable effects and close any active PiP');
  const link = document.createElement('a');
  link.href = url;
  link.textContent = 'shortened link';
  check(link.protocol === 'https:', 'use an HTTPS URL');
  const play = '/PiP ' + link.outerHTML;
  const signed = 'https://example.org/A%20B.mp4?Key=AbC&amp;X=Y';
  check(PipEffect.videoUrl(signed) === signed.replace('&amp;', '&'), 'signed URL');
  check(!PipEffect.videoUrl('javascript:void(0)'), 'reject non-video schemes');

  try {
    receive(play, 'not-a-mod');
    receive(play, CLIENT.name, Date.now() - 60000);
    check(!video(), 'ignore viewers and old commands');
    receive('/pip ' + link.href);
    const first = video();
    check(first?.src === link.href, 'plain URL');
    check(document.querySelector('.c-pip-move').textContent === 'Multistream Drifter', 'panel title');
    receive(play);
    check(!first.isConnected && !first.hasAttribute('src'), 'release previous video');
    check(document.querySelectorAll('.c-pip').length === 1, 'single player');
    document.querySelector('.c-pip-close').click();
    check(!video(), 'local close');
    receive(play);
    receive('/PIP CLOSE');
    check(!video(), 'command close');
    receive(play);
    PipEffect.disable();
    receive(play);
    check(!video(), 'disable stops and blocks playback');
    PipEffect.enable();

    receive(play);
    const player = video();
    check(player?.src === link.href, 'use the anchor href');
    await waitFor(player, 'playing');
    check(!player.muted && player.volume === 0.75, 'start with sound at 75%');
    check(player.controls && player.playsInline, 'inline playback');
    const ended = waitFor(player, 'ended');
    player.currentTime = Math.max(0, player.duration - 0.5);
    await ended;
    check(!video() && !player.hasAttribute('src'), 'release video on end');
    return 'PiP tests passed';
  } finally {
    PipEffect.stop();
    PipEffect.enable();
  }
}
