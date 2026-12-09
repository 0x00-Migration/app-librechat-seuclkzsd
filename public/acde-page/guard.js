// First script of the page: keeps LibreChat's own links inside the page.
//
// In Dopame a full navigation or reload of an app page stops the app's backend and starts it again, which
// here means starting LibreChat's server again: several seconds of waiting. LibreChat's web client is a
// single-page app, but a few of its links are plain <a href> links that make the browser load a new
// document ("Sign up" on the sign-in page, "Login" on the registration page, the links of the password
// pages). This script turns a click on such a link into a route change of the client's router, which
// shows the same page at once. Links the router handles itself, links to other sites, downloads and
// links LibreChat's server answers (/api, /oauth, /images) are left alone.
;(function () {
  'use strict'
  var SERVER = /^\/(api|oauth|images|avatars|acde|acde-page|assets)(\/|$)/
  window.addEventListener('click', function (e) {
    // the router's own links have already called preventDefault by now (React handles the event at the
    // root of the document, before it reaches window)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null
    if (!a || a.hasAttribute('download') || (a.target && a.target !== '_self')) return
    var url
    try {
      url = new URL(a.href, location.href)
    } catch (err) {
      return
    }
    if (url.origin !== location.origin || SERVER.test(url.pathname)) return
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return
    e.preventDefault()
    history.pushState(null, '', url.pathname + url.search + url.hash)
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
  })
})()
