/*!
 * flipphone.js — a ringing, vibrating, flip-open phone in the corner of the page.
 * Requires jQuery 1.9+.
 *
 * Usage:
 *   FlipPhone.start({
 *     screenImage: 'wallpaper.jpg',   // shown on the phone screen when it flips open
 *     centerImage: 'message.jpg'      // pops up in the middle of the screen, then takes over the page
 *   }).then(function () {
 *     // ...later, from anywhere:
 *     FlipPhone.vibrate('another.jpg');
 *   });
 *
 *   FlipPhone.destroy();              // remove everything
 */
(function ($, window, document) {
  'use strict';

  var DEFAULTS = {
    screenImage: '',          // image on the phone screen after it opens
    centerImage: '',          // image that pops up centred, then enlarges
    ringDelay: 3000,          // ms after start() before it rings
    ringDuration: 2500,       // ms of ringing + vibrating
    openPause: 1200,          // ms after opening before the centre image pops up
    holdBeforeTakeover: 0, // ms the centre image sits on the phone before enlarging
    takeoverDuration: 700,    // ms for the enlarge animation
    takeover: 'viewport',     // 'viewport' = fill the browser window, 'phone' = fill the phone screen
    ringtone: null,           // optional audio URL; if empty, a retro ringtone is synthesised
    zIndex: 99999,
    onComplete: null          // callback when the takeover has finished
  };

  var CSS = [
    '.fp-wrap{position:fixed;right:24px;bottom:20px;width:120px;height:330px;perspective:1000px;pointer-events:none;opacity:0;transform:translateY(60px);transition:opacity .5s ease,transform .5s ease;font-family:Arial,Helvetica,sans-serif}',
    '.fp-wrap.fp-in{opacity:1;transform:translateY(0)}',
    '.fp-body{position:absolute;left:0;top:0;width:100%;height:100%;transform-style:preserve-3d}',

    /* bottom half: keypad */
    '.fp-base{position:absolute;left:0;bottom:0;width:120px;height:165px;box-sizing:border-box;padding:16px 12px 14px;border-radius:8px 8px 24px 24px;background:linear-gradient(160deg,#4b5563,#1f2937);box-shadow:0 10px 25px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.15)}',
    '.fp-hinge{position:absolute;left:10px;right:10px;top:-5px;height:10px;border-radius:5px;background:linear-gradient(#6b7280,#374151)}',
    '.fp-nav{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}',
    '.fp-nav span{display:block;width:24px;height:9px;border-radius:5px;background:#9ca3af}',
    '.fp-nav .fp-dpad{width:30px;height:20px;border-radius:50%;background:radial-gradient(#d1d5db,#6b7280)}',
    '.fp-keys{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}',
    '.fp-keys span{height:20px;line-height:20px;border-radius:6px;background:linear-gradient(#e5e7eb,#9ca3af);color:#111827;font-size:10px;font-weight:bold;text-align:center}',

    /* top half: the lid, hinged at its bottom edge */
    '.fp-lid{position:absolute;left:0;top:0;width:120px;height:165px;transform-origin:50% 100%;transform-style:preserve-3d;transform:rotateX(-180deg);transition:transform .8s cubic-bezier(.3,1.35,.5,1)}',
    '.fp-open .fp-lid{transform:rotateX(0deg)}',
    '.fp-face{position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;-webkit-backface-visibility:hidden;backface-visibility:hidden}',
    '.fp-front{border-radius:24px 24px 8px 8px;background:linear-gradient(200deg,#4b5563,#1f2937);box-shadow:inset 0 1px 0 rgba(255,255,255,.15)}',
    '.fp-back{border-radius:8px 8px 24px 24px;transform:rotateX(180deg) translateZ(2px);background:linear-gradient(20deg,#6b7280,#1f2937);box-shadow:0 10px 25px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.2)}',

    /* inside of lid */
    '.fp-speaker{position:absolute;top:9px;left:50%;width:30px;height:4px;margin-left:-15px;border-radius:2px;background:#111}',
    '.fp-screen{position:absolute;left:10px;right:10px;top:22px;bottom:18px;border-radius:4px;background:#0b1220;overflow:hidden;box-shadow:inset 0 0 0 3px #111}',
    '.fp-screen-img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;opacity:0}',
    '.fp-center{position:absolute;left:50%;top:50%;width:60%;transform:translate(-50%,-50%) scale(0);}',
    '.fp-center.fp-pop{transform:translate(-4%, -60%) scale(1.6)}',

    /* outside of lid */
    '.fp-camera{position:absolute;top:12px;left:50%;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:radial-gradient(#60a5fa,#111 70%)}',
    '.fp-outer{position:absolute;top:30px;left:50%;width:58px;height:40px;margin-left:-29px;border-radius:5px;background:#0b1220;box-shadow:inset 0 0 0 2px #111;color:#7dd3fc;font-size:9px;display:flex;align-items:center;justify-content:center;text-align:center}',
    '.fp-outer b{display:block;font-size:15px;line-height:1}',
    '.fp-call{display:none}',
    '.fp-ringing .fp-clock{display:none}',
    '.fp-ringing .fp-call{display:block;animation:fp-flash .5s steps(2) infinite}',
    '.fp-led{position:absolute;top:82px;left:50%;width:6px;height:6px;margin-left:-3px;border-radius:50%;background:#374151}',
    '.fp-ringing .fp-led{animation:fp-led .4s steps(2) infinite}',

    /* ring waves */
    '.fp-waves{position:absolute;left:50%;bottom:82px;width:0;height:0}',
    '.fp-waves i{position:absolute;left:-60px;top:-60px;width:120px;height:120px;box-sizing:border-box;border-radius:50%;border:3px solid rgba(34,197,94,.75);opacity:0}',
    '.fp-ringing .fp-waves i{animation:fp-wave 1.2s ease-out infinite}',
    '.fp-ringing .fp-waves i:nth-child(2){animation-delay:.4s}',
    '.fp-ringing .fp-waves i:nth-child(3){animation-delay:.8s}',

    /* vibration */
    '.fp-buzz{animation:fp-shake .15s linear infinite}',
    '.fp-overlay.fp-buzz{animation:fp-shake-lg .15s linear infinite}',

    /* full-window takeover */
    '.fp-overlay{position:fixed;}',
    '.fp-overlay img{display:block;width:100%;height:100%;object-fit:cover}',

    '@keyframes fp-shake{0%,100%{transform:translate(0,0) rotate(0)}20%{transform:translate(-3px,1px) rotate(-4deg)}40%{transform:translate(3px,-1px) rotate(4deg)}60%{transform:translate(-3px,0) rotate(-3deg)}80%{transform:translate(3px,1px) rotate(3deg)}}',
    '@keyframes fp-shake-lg{0%,100%{transform:translate(0,0) rotate(0)}20%{transform:translate(-8px,3px) rotate(-.6deg)}40%{transform:translate(8px,-3px) rotate(.6deg)}60%{transform:translate(-6px,0) rotate(-.4deg)}80%{transform:translate(6px,3px) rotate(.4deg)}}',
    '@keyframes fp-wave{0%{transform:scale(.6);opacity:.9}100%{transform:scale(1.8);opacity:0}}',
    '@keyframes fp-led{0%{background:#22c55e;box-shadow:0 0 8px #22c55e}100%{background:#374151;box-shadow:none}}',
    '@keyframes fp-flash{0%{opacity:1}100%{opacity:.35}}'
  ].join('\n');

  var state = null;

  /* ---------- helpers ---------- */

  function injectCss() {
    if (!$('#fp-styles').length) {
      $('<style id="fp-styles"></style>').text(CSS).appendTo('head');
    }
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function wait(s, ms) {
    return new Promise(function (resolve) {
      s.timers.push(setTimeout(resolve, ms));
    });
  }

  function preload(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = img.onerror = function () { resolve(); };
      img.src = src;
    });
  }

  function buzzDevice(pattern) {
    // Real vibration on phones that support it (needs a prior user tap on most browsers)
    if (navigator.vibrate) {
      try { navigator.vibrate(pattern); } catch (e) { /* ignore */ }
    }
  }

  function playRingtone(url, duration) {
    if (url) {
      var audio = new Audio(url);
      audio.loop = true;
      var p = audio.play();
      if (p && p.catch) p.catch($.noop);
      return function () { audio.pause(); audio.currentTime = 0; };
    }

    // Synthesised retro "brrring" (square-wave trill)
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return $.noop;
    var ctx;
    try { ctx = new Ctx(); } catch (e) { return $.noop; }
    if (ctx.state === 'suspended' && ctx.resume) ctx.resume();

    var gain = ctx.createGain();
    gain.gain.value = 0.06;
    gain.connect(ctx.destination);

    var t = ctx.currentTime + 0.05,
        end = t + duration / 1000,
        notes = [1320, 1760],
        step = 0.07,
        i, osc;

    while (t < end) {
      for (i = 0; i < 10 && t < end; i++) {
        osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = notes[i % 2];
        osc.connect(gain);
        osc.start(t);
        osc.stop(t + step * 0.9);
        t += step;
      }
      t += 0.35; // pause between trills
    }

    return function () { try { ctx.close(); } catch (e) { /* ignore */ } };
  }

  function swapImage($img, src) {
    return preload(src).then(function () {
      return new Promise(function (resolve) {
        $img.stop(true).fadeTo(150, 0, function () {
          $img.attr('src', src).fadeTo(250, 1, function () { resolve(); });
        });
      });
    });
  }

  /* ---------- build ---------- */

  function build(o) {
    var keyHtml = '';
    $.each('123456789*0#'.split(''), function (_, k) { keyHtml += '<span>' + k + '</span>'; });

    var $wrap = $(
      '<div class="fp-wrap" aria-hidden="true">' +
        '<div class="fp-waves"><i></i><i></i><i></i></div>' +
        '<div class="fp-body">' +
          '<div class="fp-base">' +
            '<div class="fp-hinge"></div>' +
            '<div class="fp-nav"><span></span><span class="fp-dpad"></span><span></span></div>' +
            '<div class="fp-keys">' + keyHtml + '</div>' +
          '</div>' +
          '<div class="fp-lid">' +
            '<div class="fp-face fp-front"><div class="fp-speaker"></div><div class="fp-screen"></div></div>' +
            '<div class="fp-face fp-back">' +
              '<div class="fp-camera"></div>' +
              '<div class="fp-outer"><span class="fp-clock"></span><span class="fp-call"><b>&#9742;</b>Incoming</span></div>' +
              '<div class="fp-led"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );

    $wrap.css('z-index', o.zIndex);

    var d = new Date();
    $wrap.find('.fp-clock').text(pad(d.getHours()) + ':' + pad(d.getMinutes()));

    if (o.screenImage) {
      $('<img class="fp-screen-img" alt="">').attr('src', o.screenImage).appendTo($wrap.find('.fp-screen'));
    }
    return $wrap;
  }

  /* ---------- sequence steps ---------- */

  function ring(s) {
    s.$wrap.addClass('fp-ringing');
    s.$body.addClass('fp-buzz');
    buzzDevice([400, 200, 400, 200, 400, 200, 400]);
    s.stopRing = playRingtone(s.o.ringtone, s.o.ringDuration);

    return wait(s, s.o.ringDuration).then(function () {
      s.stopRing();
      s.stopRing = $.noop;
      s.$wrap.removeClass('fp-ringing');
      s.$body.removeClass('fp-buzz');
    });
  }

  function flipOpen(s) {
    s.$wrap.addClass('fp-open');
    s.$screen.find('.fp-screen-img').delay(350).fadeTo(500, 1);
    return wait(s, 900);
  }

  function popCenter(s) {
    if (!s.o.centerImage) return Promise.resolve();
    return preload(s.o.centerImage).then(function () {
      var $c = $('<img class="fp-center" alt="">').attr('src', s.o.centerImage).appendTo(s.$screen);
      $c[0].offsetWidth; // force reflow so the transition runs
      $c.addClass('fp-pop');
      return wait(s, 0 + s.o.holdBeforeTakeover);
    });
  }

  function takeover(s) {
    var $c = s.$screen.find('.fp-center');
    if (!$c.length) return Promise.resolve();

    if (s.o.takeover === 'phone') {
      var k = Math.max(s.$screen.width() / $c.outerWidth(), s.$screen.height() / $c.outerHeight());
      $c.css({ transform: 'translate(-50%,-50%) scale(' + k + ')', borderRadius: 0 });
      return wait(s, 600);
    }

    // Lift the image off the phone into a fixed overlay at the same spot, then grow it.
    var r = $c[0].getBoundingClientRect();
    var $ov = $('<div class="fp-overlay"><img alt=""></div>').css({
      top: r.top, left: r.left, width: r.width, height: r.height, zIndex: s.o.zIndex + 1
    });
    $ov.find('img').attr('src', $c.attr('src'));
    $ov.appendTo(document.body);
    s.$overlay = $ov;
    $c.css('visibility', 'hidden');

    return new Promise(function (resolve) {
      $ov.animate(
        { top: -$(window).height() , left: -$(window).width(), width: $(window).width() * 3, height: $(window).height() * 3},
        s.o.takeoverDuration, 'swing',
        function () {
          $ov.css({ display:'none' });
          resolve();
        }
      );
    });
  }

  /* ---------- public API ---------- */

  function start(options) {
    destroy(true);
    injectCss();

    var o = $.extend({}, DEFAULTS, options);
    var $wrap = build(o).appendTo(document.body);
    var s = state = {
      o: o,
      $wrap: $wrap,
      $body: $wrap.find('.fp-body'),
      $screen: $wrap.find('.fp-screen'),
      $overlay: null,
      timers: [],
      stopRing: $.noop
    };

    $wrap[0].offsetWidth;
    $wrap.addClass('fp-in');

    return wait(s, o.ringDelay)
      .then(function () { return ring(s); })
      .then(function () { return flipOpen(s); })
      .then(function () { return wait(s, o.openPause); })
      .then(function () { return popCenter(s); })
      .then(function () { return takeover(s); })
      .then(function () { if ($.isFunction(o.onComplete)) o.onComplete(); });
  }

  /**
   * Vibrate again and show a different image.
   * If the image has taken over the window, the takeover shakes and swaps;
   * otherwise the phone shakes and its screen image swaps.
   */
  function vibrate(image, options) {
    var s = state;
    if (!s) {
      if (window.console) console.warn('FlipPhone.vibrate(): call FlipPhone.start() first.');
      return Promise.resolve();
    }
    var o = $.extend({ duration: 900, pattern: [200, 100, 200, 100, 300] }, options);
    var $target, $img;

    if (s.$overlay) {
      $target = s.$overlay;
      $img = s.$overlay.find('img');
    } else {
      $target = s.$body;
      $img = s.$screen.find('.fp-center');
      if (!$img.length) $img = s.$screen.find('.fp-screen-img');
      if (!$img.length) $img = $('<img class="fp-screen-img" alt="">').appendTo(s.$screen);
    }

    $target.addClass('fp-buzz');
    buzzDevice(o.pattern);

    return wait(s, o.duration).then(function () {
      $target.removeClass('fp-buzz');
      if (image) return swapImage($img, image);
    });
  }

  function destroy(instant) {
    if (!state) return;
    var s = state;
    state = null;
    $.each(s.timers, function (_, t) { clearTimeout(t); });
    s.stopRing();
    var $els = s.$wrap.add(s.$overlay || $());
    if (instant === true) $els.remove();
    else $els.stop(true).fadeOut(300, function () { $(this).remove(); });
  }

  window.FlipPhone = $.flipPhone = {
    start: start,
    vibrate: vibrate,
    destroy: destroy,
    defaults: DEFAULTS
  };

})(jQuery, window, document);
