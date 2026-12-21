'use client';

import { useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { FormField } from '../input';
import { Select } from '../select';

const regions =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' ',
  );

export function NodeCountry({ value, onChange }: { value?: string; onChange?: (code: string) => void }) {
  const { lang } = useI18n();
  const [manual, setManual] = useState('');
  const code = value ?? manual;
  const ru = lang === 'ru';
  const label = ru ? 'Страна' : 'Country';
  const options = useMemo(() => {
    const names = new Intl.DisplayNames(lang, { type: 'region' });
    const english = new Intl.DisplayNames('en', { type: 'region' });
    const russian = new Intl.DisplayNames('ru', { type: 'region' });
    const countries = regions
      .map((value) => ({
        value,
        label: names.of(value) + ' · ' + value,
        searchText: [
          names.of(value),
          english.of(value),
          russian.of(value),
          value,
          value === 'NL' ? 'Голландия Holland' : '',
        ].join(' '),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, lang));
    return [
      { value: '', label: ru ? 'Автоматически по IP' : 'Detect from IP', searchText: '' },
      ...countries,
    ];
  }, [lang, ru]);
  return (
    <FormField label={label}>
      <div className="min-w-0">
        <input type="hidden" name="country" value={code} />
        <Select
          ariaLabel={label}
          searchable
          searchPlaceholder={ru ? 'Название или код' : 'Name or code'}
          value={code}
          options={options}
          minMenuWidth={250}
          onChange={onChange ?? setManual}
        />
        {code === 'NE' && (
          <small role="status" className="block mt-2 text-[var(--axo-status-warn)]">
            {ru
              ? 'NE — Нигер. Для Нидерландов выберите NL.'
              : 'NE is Niger. Choose NL for the Netherlands.'}
          </small>
        )}
      </div>
    </FormField>
  );
}
