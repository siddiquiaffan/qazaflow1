import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Keyboard, StyleSheet, TextInput, View } from 'react-native';

import { PRAYER_ICONS } from '@/components/prayerMeta';
import { Screen } from '@/components/Screen';
import { useTheme } from '@/components/theme';
import { useToast } from '@/components/Toast';
import { Button, Card, IconButton, T } from '@/components/ui';
import { parsePendingCount, planPendingAdjustments, type PendingDrafts } from '@/domain/pendingCounts';
import { PRAYERS, type Prayer } from '@/domain/prayers';
import { toAsciiDigits, useT } from '@/i18n';
import { savePendingCounts } from '@/services/ledger';
import { useLedger } from '@/store';

export default function AdjustScreen() {
  const theme = useTheme();
  const { t, digits, prayer: name } = useT();
  const { summary, refresh } = useLedger();
  const showToast = useToast((s) => s.show);
  const [drafts, setDrafts] = useState<PendingDrafts>({});
  const [saveError, setSaveError] = useState(false);
  const plan = planPendingAdjustments(summary, drafts);
  const dirty = Object.keys(drafts).length > 0;

  const edit = (prayer: Prayer, text: string) => {
    setSaveError(false);
    setDrafts((prev) => {
      const next = { ...prev };
      const saved = summary.remaining[prayer];
      if (text === String(saved)) delete next[prayer];
      else next[prayer] = { text, expected: prev[prayer]?.expected ?? saved };
      return next;
    });
  };

  const discard = () => {
    Keyboard.dismiss();
    setSaveError(false);
    setDrafts({});
  };

  const save = () => {
    Keyboard.dismiss();
    setSaveError(false);
    try {
      const result = savePendingCounts(drafts);
      refresh();
      if (!result.ok) return;
      setDrafts({});
      if (result.changes.length > 0) showToast(t('counts.saved'));
    } catch {
      setSaveError(true);
    }
  };

  const error = saveError
    ? t('counts.saveError')
    : !plan.ok
      ? t(
          plan.reason === 'stale' ? 'counts.stale' : plan.reason === 'too-large' ? 'counts.tooLarge' : 'counts.invalid',
          { prayer: name(plan.prayer) },
        )
      : null;

  return (
    <Screen
      title={t('settings.adjust')}
      footer={
        <View style={{ gap: 8 }}>
          {error ? (
            <T variant="caption" color="danger" accessibilityLiveRegion="polite">
              {error}
            </T>
          ) : null}
          <View style={styles.actions}>
            {dirty ? <Button label={t('counts.discard')} onPress={discard} variant="tonal" style={styles.grow} /> : null}
            <Button
              label={t('counts.save')}
              onPress={save}
              disabled={!plan.ok || plan.changes.length === 0}
              style={styles.grow}
            />
          </View>
        </View>
      }
    >
      <Card tone="tinted" style={styles.summary}>
        <T variant="heading">{t('counts.total', { count: summary.totalRemaining })}</T>
        <T variant="caption" color="muted">{t('counts.instructions')}</T>
        {plan.ok && plan.changes.length > 0 ? (
          <T variant="caption" color="primary">{t('counts.preview', { count: plan.totalRemaining })}</T>
        ) : null}
      </Card>

      {PRAYERS.map((prayer) => {
        const saved = summary.remaining[prayer];
        const text = drafts[prayer]?.text ?? String(saved);
        const parsed = parsePendingCount(text);
        const label = t('counts.dialog', { prayer: name(prayer) });
        const invalid = parsed === null || (!plan.ok && plan.prayer === prayer);
        return (
          <Card key={prayer} style={styles.prayer}>
            <View style={styles.row}>
              <MaterialCommunityIcons name={PRAYER_ICONS[prayer]} size={24} color={theme.primary} />
              <T variant="subheading" style={styles.grow}>{name(prayer)}</T>
              <T variant="caption" color="muted">{t('counts.savedValue', { count: saved })}</T>
            </View>
            <View style={styles.row}>
              <IconButton
                icon="remove"
                label={t('counts.decrease', { prayer: name(prayer) })}
                disabled={parsed === null || parsed === 0}
                onPress={() => {
                  if (parsed !== null && parsed > 0) edit(prayer, String(parsed - 1));
                }}
              />
              <TextInput
                accessibilityLabel={label}
                keyboardType="number-pad"
                selectTextOnFocus
                value={digits(text)}
                onChangeText={(raw) => edit(prayer, toAsciiDigits(raw))}
                style={[
                  styles.input,
                  { color: theme.text, backgroundColor: theme.bg, borderColor: invalid ? theme.danger : theme.border },
                ]}
              />
              <IconButton
                icon="add"
                label={t('counts.increase', { prayer: name(prayer) })}
                disabled={parsed === null || parsed >= Number.MAX_SAFE_INTEGER}
                onPress={() => {
                  if (parsed !== null && parsed < Number.MAX_SAFE_INTEGER) edit(prayer, String(parsed + 1));
                }}
              />
            </View>
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  summary: { gap: 6 },
  prayer: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { flexDirection: 'row', gap: 8 },
  grow: { flex: 1 },
  input: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 20,
    textAlign: 'center',
    writingDirection: 'ltr',
  },
});
