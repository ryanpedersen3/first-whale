import { Head, Html, Main, NextScript } from "next/document";

/**
 * Next injects FOUC prevention (`body{display:none}`) until hydration. If the main CSS
 * bundle fails to load or hydration errors, the body can stay hidden — a “blank” page with
 * content still in the DOM. Inline `display` on `<body>` overrides that rule regardless of CSS.
 */
export default function Document() {
  return (
    <Html lang="en">
      <Head>
        <script
          // Runs before paint; removes Next’s hide-body stylesheet so content is visible even if JS chunks fail later.
          dangerouslySetInnerHTML={{
            __html:
              'document.querySelectorAll("[data-next-hide-fouc]").forEach(function(n){n.parentNode&&n.parentNode.removeChild(n)});'
          }}
        />
      </Head>
      <body style={{ display: "block", margin: 0 }} suppressHydrationWarning>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
