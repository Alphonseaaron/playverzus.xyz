'use strict';
const MANIFEST = 'flutter-app-manifest';
const TEMP = 'flutter-temp-cache';
const CACHE_NAME = 'flutter-app-cache';

const RESOURCES = {"assets/AssetManifest.bin": "c55613f73a4f7ff4ce1b58f916b5a954",
"assets/AssetManifest.bin.json": "624e124ae283522100d4fd64ab2122ec",
"assets/assets/branding/app_icon.png": "6b657576b06d3b09a21efcdccddeb546",
"assets/assets/branding/crossmint_icon.png": "b0683fde975587be44f3a13d83e17d29",
"assets/assets/branding/crossmint_logo.png": "25d2ac9dc55c8a76d46819eb9a27a790",
"assets/assets/branding/playverzus_logo.png": "975ef8200470b1e74f996ffc94f5f7b8",
"assets/assets/branding/playverzus_logo_full.png": "975ef8200470b1e74f996ffc94f5f7b8",
"assets/assets/branding/playverzus_logo_transparent.png": "975ef8200470b1e74f996ffc94f5f7b8",
"assets/assets/branding/playverzus_mark.png": "4830f7128475f6de4a82fdab1b297ff1",
"assets/assets/branding/playverzus_mark_transparent.png": "4830f7128475f6de4a82fdab1b297ff1",
"assets/assets/games/8ballpool_banner.jpg": "107b5ecfbcd84885a7bfe30a782e345f",
"assets/assets/games/8ballpool_poster.jpg": "2fa37311185e6b8c19c8e418ed50691f",
"assets/assets/games/apex_banner.jpg": "d8111297794a83e741d2265bfbb0d6b7",
"assets/assets/games/apex_poster.jpg": "fe5725d0fc2934155df5c20e190b06ec",
"assets/assets/games/checkers_banner.jpg": "1b02f307a343c222a0749970b229f0ef",
"assets/assets/games/checkers_poster.jpg": "018fe6339af7ea3f50506eabbbd200db",
"assets/assets/games/chess_banner.jpg": "2d0d7ed199ea2d673e59a2cf3e037cda",
"assets/assets/games/chess_poster.jpg": "fb79692c15f06f8ebadca153a46992b5",
"assets/assets/games/chess_pvz_banner.jpg": "b34a9711aa7a4ab602c498e405502c75",
"assets/assets/games/chess_pvz_poster.jpg": "dbb1b0b803c0bd399319e7634cf5941d",
"assets/assets/games/clean_fcm_logo_white.png": "3f92a5a0eaec4d0f751edce11b08728c",
"assets/assets/games/cs2_banner.jpg": "7c4c51b6476508290510a55f63e043c4",
"assets/assets/games/cs2_poster.jpg": "136f20c925d9fe60a4ad78275c9e405f",
"assets/assets/games/eafcm_banner.jpg": "ad1e2d3c846228ea8794e02d482516ef",
"assets/assets/games/eafcm_poster.jpg": "240583c8f3346ffdeac81ef5d7ef5608",
"assets/assets/games/efootballm_banner.jpg": "9796ef01690cd38f77aa44a69ec0bdb3",
"assets/assets/games/efootballm_poster.jpg": "9525dc19669548cc1862320f020725b1",
"assets/assets/games/efootball_banner.jpg": "9796ef01690cd38f77aa44a69ec0bdb3",
"assets/assets/games/efootball_poster.jpg": "9525dc19669548cc1862320f020725b1",
"assets/assets/games/fc27_banner.jpg": "0fd44da39a0e7faec8d08580bceebb4d",
"assets/assets/games/fc27_poster.jpg": "240583c8f3346ffdeac81ef5d7ef5608",
"assets/assets/games/fcm_logo_hd_transparent.png": "15690dbee95e492a2b9134bba1ccf6f6",
"assets/assets/games/fortnite_banner.jpg": "802476fdb0712ade5f456e383fee99f8",
"assets/assets/games/fortnite_poster.jpg": "d6cf6600384d7417cf40427846db3ebd",
"assets/assets/games/lol_banner.jpg": "ac2387d15adc96abb7d8d7219106b3de",
"assets/assets/games/lol_poster.jpg": "f0432760207c41d6a529e1bb0e5806c2",
"assets/assets/games/mlbb_banner.jpg": "4c9ad4a7e7544d396fd6f2407a6f85be",
"assets/assets/games/mlbb_poster.jpg": "80abde48606102227f0626217b8e5d21",
"assets/assets/games/pubgm_banner.jpg": "71577495e75442983ae508aa5d41f077",
"assets/assets/games/pubgm_poster.jpg": "a182fcac5dbd922f98872cd16deda42e",
"assets/assets/games/pubgpc_banner.jpg": "b11e3ef9ca27251116fa743e51d4ac8c",
"assets/assets/games/pubgpc_poster.jpg": "08ea07f630bdeea3598c3fa363594307",
"assets/assets/games/subway_banner.jpg": "c8cd6732dd3538a6209c83ac91eb2d08",
"assets/assets/games/subway_poster.jpg": "9c3997dc7f4477e3f5d9b33ab52190b7",
"assets/assets/games/valorant_banner.jpg": "7d1ee04ea421c76a448856ee06e77a79",
"assets/assets/games/valorant_poster.jpg": "52bc271e24973d696b9911b432f1f4e0",
"assets/FontManifest.json": "dc3d03800ccca4601324923c0b1d6d57",
"assets/fonts/MaterialIcons-Regular.otf": "9512756dcd24c22c3ecca080f22c5d8b",
"assets/NOTICES": "888ebf0aa1f7c568d94b885839bf610f",
"assets/packages/cupertino_icons/assets/CupertinoIcons.ttf": "b91d64521d2f4efe880eca28f52baef5",
"assets/shaders/ink_sparkle.frag": "ecc85a2e95f5e9f53123dcaf8cb9b6ce",
"assets/shaders/stretch_effect.frag": "40d68efbbf360632f614c731219e95f0",
"canvaskit/canvaskit.js": "8331fe38e66b3a898c4f37648aaf7ee2",
"canvaskit/canvaskit.js.symbols": "a3c9f77715b642d0437d9c275caba91e",
"canvaskit/canvaskit.wasm": "9b6a7830bf26959b200594729d73538e",
"canvaskit/chromium/canvaskit.js": "a80c765aaa8af8645c9fb1aae53f9abf",
"canvaskit/chromium/canvaskit.js.symbols": "e2d09f0e434bc118bf67dae526737d07",
"canvaskit/chromium/canvaskit.wasm": "a726e3f75a84fcdf495a15817c63a35d",
"canvaskit/skwasm.js": "8060d46e9a4901ca9991edd3a26be4f0",
"canvaskit/skwasm.js.symbols": "3a4aadf4e8141f284bd524976b1d6bdc",
"canvaskit/skwasm.wasm": "7e5f3afdd3b0747a1fd4517cea239898",
"canvaskit/skwasm_heavy.js": "740d43a6b8240ef9e23eed8c48840da4",
"canvaskit/skwasm_heavy.js.symbols": "0755b4fb399918388d71b59ad390b055",
"canvaskit/skwasm_heavy.wasm": "b0be7910760d205ea4e011458df6ee01",
"downloads/native-manifest.json": "561a2779f65bbd46950bdd0c25c35d18",
"downloads/playverzus-v2-revenue-model.pdf": "bf424bcfec9f066424b00fdf319d2581",
"favicon.png": "c020eae8ee9b442e587d4c4957598039",
"flutter.js": "24bc71911b75b5f8135c949e27a2984e",
"flutter_bootstrap.js": "85369ff1090c03a8656a41294c45641b",
"icons/Icon-192.png": "05a5d95de285c415b1421211179ace6d",
"icons/Icon-512.png": "6b657576b06d3b09a21efcdccddeb546",
"icons/Icon-maskable-192.png": "e8042da600fb4ab51350948771e0b983",
"icons/Icon-maskable-512.png": "98f6cb788f0a7fd33f4d59880d1da132",
"index.html": "4ee0f68080d10d0b509e702075becf53",
"/": "4ee0f68080d10d0b509e702075becf53",
"main.dart.js": "09403303b2676bf5459c4fa4c2e5e176",
"manifest.json": "2d0e9fa2297a7540024e81053bbf83ff",
"version.json": "c90b081b4f0366ca0d89d5642ef73156"};
// The application shell files that are downloaded before a service worker can
// start.
const CORE = ["main.dart.js",
"index.html",
"flutter_bootstrap.js",
"assets/AssetManifest.bin.json",
"assets/FontManifest.json"];

// During install, the TEMP cache is populated with the application shell files.
self.addEventListener("install", (event) => {
  self.skipWaiting();
  return event.waitUntil(
    caches.open(TEMP).then((cache) => {
      return cache.addAll(
        CORE.map((value) => new Request(value, {'cache': 'reload'})));
    })
  );
});
// During activate, the cache is populated with the temp files downloaded in
// install. If this service worker is upgrading from one with a saved
// MANIFEST, then use this to retain unchanged resource files.
self.addEventListener("activate", function(event) {
  return event.waitUntil(async function() {
    try {
      var contentCache = await caches.open(CACHE_NAME);
      var tempCache = await caches.open(TEMP);
      var manifestCache = await caches.open(MANIFEST);
      var manifest = await manifestCache.match('manifest');
      // When there is no prior manifest, clear the entire cache.
      if (!manifest) {
        await caches.delete(CACHE_NAME);
        contentCache = await caches.open(CACHE_NAME);
        for (var request of await tempCache.keys()) {
          var response = await tempCache.match(request);
          await contentCache.put(request, response);
        }
        await caches.delete(TEMP);
        // Save the manifest to make future upgrades efficient.
        await manifestCache.put('manifest', new Response(JSON.stringify(RESOURCES)));
        // Claim client to enable caching on first launch
        self.clients.claim();
        return;
      }
      var oldManifest = await manifest.json();
      var origin = self.location.origin;
      for (var request of await contentCache.keys()) {
        var key = request.url.substring(origin.length + 1);
        if (key == "") {
          key = "/";
        }
        // If a resource from the old manifest is not in the new cache, or if
        // the MD5 sum has changed, delete it. Otherwise the resource is left
        // in the cache and can be reused by the new service worker.
        if (!RESOURCES[key] || RESOURCES[key] != oldManifest[key]) {
          await contentCache.delete(request);
        }
      }
      // Populate the cache with the app shell TEMP files, potentially overwriting
      // cache files preserved above.
      for (var request of await tempCache.keys()) {
        var response = await tempCache.match(request);
        await contentCache.put(request, response);
      }
      await caches.delete(TEMP);
      // Save the manifest to make future upgrades efficient.
      await manifestCache.put('manifest', new Response(JSON.stringify(RESOURCES)));
      // Claim client to enable caching on first launch
      self.clients.claim();
      return;
    } catch (err) {
      // On an unhandled exception the state of the cache cannot be guaranteed.
      console.error('Failed to upgrade service worker: ' + err);
      await caches.delete(CACHE_NAME);
      await caches.delete(TEMP);
      await caches.delete(MANIFEST);
    }
  }());
});
// The fetch handler redirects requests for RESOURCE files to the service
// worker cache.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== 'GET') {
    return;
  }
  var origin = self.location.origin;
  var key = event.request.url.substring(origin.length + 1);
  // Redirect URLs to the index.html
  if (key.indexOf('?v=') != -1) {
    key = key.split('?v=')[0];
  }
  if (event.request.url == origin || event.request.url.startsWith(origin + '/#') || key == '') {
    key = '/';
  }
  // If the URL is not the RESOURCE list then return to signal that the
  // browser should take over.
  if (!RESOURCES[key]) {
    return;
  }
  // If the URL is the index.html, perform an online-first request.
  if (key == '/') {
    return onlineFirst(event);
  }
  event.respondWith(caches.open(CACHE_NAME)
    .then((cache) =>  {
      return cache.match(event.request).then((response) => {
        // Either respond with the cached resource, or perform a fetch and
        // lazily populate the cache only if the resource was successfully fetched.
        return response || fetch(event.request).then((response) => {
          if (response && Boolean(response.ok)) {
            cache.put(event.request, response.clone());
          }
          return response;
        });
      })
    })
  );
});
self.addEventListener('message', (event) => {
  // SkipWaiting can be used to immediately activate a waiting service worker.
  // This will also require a page refresh triggered by the main worker.
  if (event.data === 'skipWaiting') {
    self.skipWaiting();
    return;
  }
  if (event.data === 'downloadOffline') {
    downloadOffline();
    return;
  }
});
// Download offline will check the RESOURCES for all files not in the cache
// and populate them.
async function downloadOffline() {
  var resources = [];
  var contentCache = await caches.open(CACHE_NAME);
  var currentContent = {};
  for (var request of await contentCache.keys()) {
    var key = request.url.substring(origin.length + 1);
    if (key == "") {
      key = "/";
    }
    currentContent[key] = true;
  }
  for (var resourceKey of Object.keys(RESOURCES)) {
    if (!currentContent[resourceKey]) {
      resources.push(resourceKey);
    }
  }
  return contentCache.addAll(resources);
}
// Attempt to download the resource online before falling back to
// the offline cache.
function onlineFirst(event) {
  return event.respondWith(
    fetch(event.request).then((response) => {
      return caches.open(CACHE_NAME).then((cache) => {
        cache.put(event.request, response.clone());
        return response;
      });
    }).catch((error) => {
      return caches.open(CACHE_NAME).then((cache) => {
        return cache.match(event.request).then((response) => {
          if (response != null) {
            return response;
          }
          throw error;
        });
      });
    })
  );
}
