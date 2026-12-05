import { useTranslation } from 'react-i18next';
import type { SmartExtendMode } from '../domain/alignment';
import { Select } from '../shared/Select';
import { SettingField } from '../shared/SettingsFields';

export function SmartExtendField({ value, recommended, onChange }: {
  value: SmartExtendMode;
  recommended?: boolean;
  onChange: (value: SmartExtendMode) => void;
}) {
  const { t } = useTranslation();
  const on = t('alignment.smartExtendOn');
  const off = t('alignment.smartExtendOff');
  const auto = recommended === undefined
    ? t('alignment.smartExtendAuto')
    : t('alignment.smartExtendAutoApplied', { state: recommended ? on : off });
  return <SettingField label={t('alignment.smartExtend')} description={t('alignment.smartExtendHelp')}>
    <Select name="smart_extend" aria-label={t('alignment.smartExtend')} value={value} onChange={event=>onChange(event.target.value as SmartExtendMode)}>
      <option value="auto">{auto}</option>
      <option value="on">{on}</option>
      <option value="off">{off}</option>
    </Select>
  </SettingField>;
}
