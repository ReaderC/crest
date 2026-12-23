import { useContext, useEffect, useState } from "react";
import { t } from "../../i18n";
import { fetchCloudflareZones, type CloudflareZoneItem } from "../../platform/services";
import { settings, updateSettings } from "../../settings/store";
import { Group, Row, Select } from "../../ui/controls";
import { SearchedContext } from "../settings/searchIndex";
import { SecretRow } from "../settings/SettingsView";

/** Settings → Connections → Cloudflare: a read-only token, and the zone the bar's Cloudflare widget reads, picked from the token's own. */
export function CloudflareSettings() {
  const saved = settings.use().cloudflare;
  const [zones, setZones] = useState<CloudflareZoneItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const searched = useContext(SearchedContext);
  const load = () =>
    fetchCloudflareZones().then(
      (z) => {
        setZones(z);
        setError(null);
      },
      (e) => {
        setZones([]);
        setError(String(e));
      },
    );
  // It goes to Cloudflare, so the settings search's hidden copy asks only once something is typed.
  useEffect(() => void (searched && load()), [searched]);
  const pick = (id: string) => {
    const z = zones.find((x) => x.id === id);
    if (z) updateSettings(() => ({ cloudflare: { zone: z.id, zoneName: z.name, account: z.account } }));
  };
  // Until one is picked, the menu opens on a prompt rather than on nothing.
  const options = [...(saved.zone ? [] : [{ value: "", label: t("Zone wählen") }]), ...zones.map((z) => ({ value: z.id, label: z.name }))];
  return (
    <Group title="Cloudflare" id="settings-cloudflare">
      <SecretRow
        name="cloudflare.token"
        icon="key"
        label={t("API-Token")}
        hint={error === "token-rejected" ? t("Cloudflare hat diesen Token abgelehnt: ersetzen oder löschen") : t("Nur lesen: Zone Read und Analytics Read, für Workers auch Account Analytics Read")}
        onSaved={() => void load()}
      />
      <Row
        icon="language"
        label={t("Zone")}
        hint={error === "no-key" ? t("Erst den Token sichern") : error && error !== "token-rejected" ? t("Die Zonen sind gerade nicht lesbar") : t("Für das Cloudflare-Widget der Taskleiste")}
      >
        {zones.length ? (
          <Select value={saved.zone} options={options} onChange={pick} width="w-40" />
        ) : (
          saved.zoneName && <span className="text-footnote text-label-2">{saved.zoneName}</span>
        )}
      </Row>
    </Group>
  );
}
