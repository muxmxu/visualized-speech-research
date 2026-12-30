import { create } from 'zustand';
import { zh } from './messages';

type Language = 'en' | 'zh';
export type Message = keyof typeof zh;

const key = 'vsr-language';
const saved = typeof window === 'undefined' ? null : localStorage.getItem(key);
export const useLanguage = create<Language | null>(() => saved === 'en' || saved === 'zh' ? saved : null);

const english = (message: Message) => message;
const chinese = (message: Message) => zh[message];

// Keep the original language of each surface until the first explicit choice.
export function useText(initial: Language = 'en') {
  return (useLanguage() ?? initial) === 'zh' ? chinese : english;
}

// Notifications raised from long-lived callbacks use the current preference.
export function message(key: Message) {
  return useLanguage.getState() === 'zh' ? chinese(key) : english(key);
}

export function LanguageSwitch({ initial }: { initial: Language }) {
  const selected = useLanguage() ?? initial;
  return <div className="language-switch" role="group" aria-label={selected === 'zh' ? '界面语言' : 'Interface language'}>
    {(['en', 'zh'] as const).map(language =>
      <button key={language} type="button" lang={language === 'zh' ? 'zh-CN' : 'en'} aria-pressed={selected === language}
        onClick={() => {
          localStorage.setItem(key, language);
          useLanguage.setState(language);
        }}>{language === 'zh' ? '中文' : 'EN'}</button>)}
  </div>;
}
