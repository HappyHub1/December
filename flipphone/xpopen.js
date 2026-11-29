/**
 * xp-open.js (jQuery)
 * Hides an element for a few seconds, then "opens" it like a Windows XP
 * application: an outline zooms out of your existing taskbar (or a specific
 * taskbar button) into the element's position, then the element appears.
 *
 * Usage:
 *   $('#my-window').xpOpen({ delay: 3000, taskbar: '#taskbar' });
 *   $('#my-window').xpOpen({ from: '#taskbar .notepad-btn' }).then(function () { ... });
 *
 * Options:
 *   delay        ms the element stays hidden before opening (default 3000)
 *   stagger      extra ms added per element when opening a group (default 0),
 *                e.g. $('.modals').xpOpen({ stagger: 400 }) opens them 400ms apart
 *   taskbar      selector for your existing taskbar (default '#taskbar')
 *   from         selector/element to zoom out of, e.g. the app's taskbar button,
 *                or a function returning one per element: function ($win) { ... }
 *                If omitted, the zoom starts from the left end of the taskbar.
 *   duration     ms for the zoom animation (default 300)
 *   busyCursor   show the "working in background" cursor while waiting (default true)
 *   frame        wrap the element in an XP title bar / window frame (default false)
 *   title, icon  title bar text and icon when frame is true
 *
 * Returns a jQuery Promise that resolves when the element is visible.
 */
(function ($) {
  'use strict';

  var CSS =
    'html.xp-busy, html.xp-busy * { cursor: progress !important; }' +
    '.xp-zoom { position: fixed; z-index: 2147483000; pointer-events: none; box-sizing: border-box;' +
    '  border: 3px solid #0831d9; border-top-width: 0; border-radius: 6px 6px 0 0;' +
    '  background: linear-gradient(to bottom, #0058ee 0, #0058ee 22px, rgba(236,233,216,.85) 22px); }' +
    '.xp-window { display: inline-block; vertical-align: top; max-width: 100%; box-sizing: border-box;' +
    '  border: 3px solid #0831d9; border-top: 0; border-radius: 8px 8px 0 0; background: #ece9d8;' +
    '  box-shadow: 2px 3px 10px rgba(0,0,0,.45); }' +
    '.xp-titlebar { display: flex; align-items: center; gap: 5px; height: 26px; padding: 0 4px 0 6px;' +
    '  margin: 0 -3px; border-radius: 7px 7px 0 0; color: #fff; user-select: none;' +
    '  font: bold 13px "Trebuchet MS", Tahoma, sans-serif; text-shadow: 1px 1px #0f1089;' +
    '  background: linear-gradient(to bottom, #0997ff, #0053ee 8%, #0050ee 40%, #06f 88%,' +
    '    #06f 93%, #005bff 95%, #003dd7 96%, #003dd7); }' +
    '.xp-title { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }' +
    '.xp-btn { width: 21px; height: 21px; border: 1px solid #fff; border-radius: 3px; padding: 0;' +
    '  color: #fff; cursor: pointer; font: bold 12px Tahoma, sans-serif; line-height: 1;' +
    '  background: radial-gradient(circle at 90% 90%, #0054e9 0%, #2263d5 55%, #4479e4 70%, #a3bbec 90%, #fff 100%); }' +
    '.xp-btn.xp-close { background: radial-gradient(circle at 90% 90%, #cc4600 0%, #dc6527 55%, #cd7546 70%, #ffccb2 90%, #fff 100%); }' +
    '.xp-body { background: #fff; overflow: auto; }';

  function injectStyles() {
    if (!$('#xp-open-styles').length) {
      $('<style id="xp-open-styles">').text(CSS).appendTo('head');
    }
  }

  function rect($el) {
    var r = $el[0].getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }

  // Where the zoom starts: the given button, or a small box at the taskbar's left end.
  function startRect(o, $win) {
    var from =
      typeof o.from === 'function' ? o.from.call($win[0], $win) : o.from;
    var $from = from ? $(from).first() : $();
    if ($from.length) return rect($from);

    var $bar = $(o.taskbar).first();
    if ($bar.length) {
      var b = rect($bar);
      return {
        left: b.left + 4,
        top: b.top + 2,
        width: 150,
        height: Math.max(b.height - 4, 4),
      };
    }
    return { left: 0, top: 0, width: 150, height: 24 }; // fallback: top-left corner
  }

  function wrapInWindow($el, o) {
    var $win = $(
      '<div class="xp-window">' +
        '<div class="xp-titlebar"><span class="xp-icon"></span><span class="xp-title"></span>' +
        '<button class="xp-btn">_</button><button class="xp-btn">□</button>' +
        '<button class="xp-btn xp-close">✕</button></div>' +
        '<div class="xp-body"></div>' +
        '</div>'
    );
    $win.find('.xp-icon').text(o.icon);
    $win.find('.xp-title').text(o.title);
    $win.find('.xp-close').on('click', function () {
      $win.hide();
    });
    $el.before($win);
    $win.find('.xp-body').append($el);
    return $win;
  }

  function zoom(from, to, duration) {
    var $ghost = $('<div class="xp-zoom">')
      .css($.extend({ opacity: 0.5 }, from))
      .appendTo('body');
    return $ghost
      .animate($.extend({ opacity: 1 }, to), duration, 'swing')
      .promise()
      .then(function () {
        $ghost.remove();
      });
  }

  $.fn.xpOpen = function (options) {
    var o = $.extend(
      {
        delay: 3000,
        stagger: 0,
        taskbar: '#taskbar',
        from: null,
        duration: 300,
        busyCursor: true,
        frame: false,
        title: 'Application',
        icon: '',
      },
      options
    );

    injectStyles();

    var pending = this.length; // keep the busy cursor until the last one opens
    if (o.busyCursor && pending) $('html').addClass('xp-busy');

    var promises = this.map(function (i) {
      var $win = o.frame ? wrapInWindow($(this), o) : $(this);
      var done = $.Deferred();

      // visibility (not display) keeps the layout box, so we know where to zoom to
      $win.css('visibility', 'hidden');

      setTimeout(
        function () {
          zoom(startRect(o, $win), rect($win), o.duration).then(function () {
            $win.css('visibility', '');
            if (--pending === 0) $('html').removeClass('xp-busy');
            done.resolve($win);
          });
        },
        o.delay + i * o.stagger
      );

      return done.promise();
    }).get();

    return $.when.apply($, promises);
  };
})(jQuery);
