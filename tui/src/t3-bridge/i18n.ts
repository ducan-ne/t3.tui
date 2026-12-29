import { initializeGT } from "gt-i18n";

// T3 Code's packages render their copy through gt-i18n, which throws until it is set up. The TUI shows the English
// source text, so there is no catalog to wait for: the setup is done before the promise is returned.
void initializeGT({ defaultLocale: "en" });
