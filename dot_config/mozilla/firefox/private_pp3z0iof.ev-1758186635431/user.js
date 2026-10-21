/*///////////////////////////////////////////////////////////////////////////////////////\

┏┓┏┓  ┳┳┓ ┏┳┓┳┳┳┓┏┓
┣ ┣   ┃┃┃  ┃ ┃┃┃┃┣┫
┻ ┻   ┗┛┗┛ ┻ ┻┛ ┗┛┗

FF Ultima:         https://github.com/soulhotel/FF-ULTIMA
Wiki:              https://ff-ultima.github.io/docs/getting-started
Latest Version:    https://github.com/soulhotel/FF-ULTIMA/releases/latest
License:           https://github.com/soulhotel/FF-ULTIMA/blob/main/LICENSE MPL 2.0

\////////////////////////////////////////////////////////////////////////////////////////*/

/* color schemes */

/* nav bar */

/* url bar */

/* sidebar */
// user_pref("ultima.sidebar.compact.treeviews", false);

/* sidebery */

/* findbar */

/* tabs related settings */

/* vertical tabs defaults */
user_pref("sidebar.revamp", true);
user_pref("sidebar.expandOnHover", true);
user_pref("sidebar.revamp.defaultLauncherVisible", true);
user_pref("sidebar.expandOnHoverMessage.dismissed", false);
user_pref("sidebar.visibility", "expand-on-hover");
user_pref("sidebar.revamp.round-content-area", false); /*handled by theme*/
user_pref("sidebar.animation.expand-on-hover.duration-ms", 140);
user_pref("browser.tabs.tabMinWidth", 0); /*dont touch*/

/* context menus */

/* alternate styles */

/* extra theming */

/* override wallpapers */
user_pref("browser.newtabpage.activity-stream.newtabWallpapers.customWallpaper.enabled", true);
user_pref("browser.newtabpage.activity-stream.improvesearch.handoffToAwesomebar", false);

/* extra configs */
user_pref("widget.windows.mica", true);
user_pref("widget.windows.mica.extra", true);
user_pref("widget.windows.mica.popups", 2);
user_pref("widget.windows.mica.toplevel-backdrop", 2);
user_pref("widget.macos.titlebar-blend-mode.behind-window", true);
user_pref("browser.tabs.allow_transparent_browser", false); /* user must toggle */

/* extra required */
user_pref("browser.aboutConfig.showWarning", false);
user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);
user_pref("devtools.debugger.remote-enabled", true);
user_pref("devtools.chrome.enabled", true);
user_pref("devtools.debugger.prompt-connection", false);
user_pref("svg.context-properties.content.enabled", true);
user_pref("layout.css.has-selector.enabled", true);
user_pref("widget.gtk.ignore-bogus-leave-notify", 1);
user_pref("widget.gtk.rounded-bottom-corners.enabled", true);
user_pref("widget.gtk.native-context-menus", false);

/* extra recommended */
// user_pref("browser.tabs.groups.enabled", true);
user_pref("browser.tabs.splitView.enabled", true);
// user_pref("browser.tabs.hoverPreview.enabled", true);
// user_pref("browser.tabs.groups.hoverPreview.enabled", true);
user_pref("findbar.highlightAll", true);
user_pref("browser.tabs.insertAfterCurrent", true);
user_pref("browser.search.context.loadInBackground", true);
user_pref("browser.bookmarks.openInTabClosesMenu", false);
// this animation is very inconsistent especially when compared cross-platform, better left minimal or off
user_pref("full-screen-api.transition-duration.enter", "0 0"); 
user_pref("full-screen-api.transition-duration.leave", "0 0");
user_pref("full-screen-api.warning.timeout", 0);
user_pref("general.smoothScroll", true);
user_pref("general.smoothScroll.msdPhysics.enabled", true);
