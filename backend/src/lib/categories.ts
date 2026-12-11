/**
 * The catalog's fixed category sets and the rules that put an entry into one of them.
 * Imports run every entry through these rules, so a source playlist's own categories
 * ("KINO ZAL", "SPORT 🏆", Radio Browser tags) never reach the catalog. An entry whose category
 * is already one of ours keeps it, except the fallback "Інше", which the rules may still improve on.
 */
import { DEFAULT_CATEGORY, entryGroup, type M3uEntry } from './m3u.js';
import { categoryForStation, RADIO_CATEGORIES } from './radioBrowser.js';
import type { ContentType } from './classify.js';

export { RADIO_CATEGORIES };

/** TV categories in their display order; the last one is the fallback. */
export const TV_CATEGORIES = [
  'Загальні', 'Новини', 'Регіональні', 'Фільми', 'Серіали', 'Спорт', 'Дитячі', 'Пізнавальні', 'Розважальні',
  'Музичні', 'Стиль життя', 'Хобі та відпочинок', 'Релігійні', 'Освітні', 'Іноземні', DEFAULT_CATEGORY,
] as const;
export type TvCategory = (typeof TV_CATEGORIES)[number];

export const categoriesFor = (type: ContentType): readonly string[] => (type === 'TV' ? TV_CATEGORIES : RADIO_CATEGORIES);

/** Radio entry from any source: its category is kept if it is ours, otherwise the source category is read as tags. */
export function radioCategoryFor(e: Pick<M3uEntry, 'name' | 'attributes' | 'directives'>): string {
  const group = entryGroup(e as M3uEntry) ?? '';
  if (group !== DEFAULT_CATEGORY && (RADIO_CATEGORIES as readonly string[]).includes(group)) return group;
  return categoryForStation(group, e.name);
}

export function categoryFor(e: Pick<M3uEntry, 'name' | 'attributes' | 'directives'>, type: ContentType): string {
  return type === 'TV' ? tvCategoryFor(e) : radioCategoryFor(e);
}

const re = (s: string) => new RegExp(s, 'iu');
// Word boundary that works for Cyrillic too.
const W = (words: string) => re(`(^|[^\\p{L}\\p{N}])(${words})($|[^\\p{L}\\p{N}])`);

const YEAR = re('\\((19|20)\\d\\d(-(19|20)\\d\\d)?\\)|\\|(19|20)\\d\\d\\||(19|20)\\d\\d ?(США|/)|^[^|]*\\s(19|20)\\d\\d$');
const MOVIE_BRAND = re('^(BCU|CineMan|MM|KLI|Eye|Kernel TV|GoldLine|BOX|VeleS|NEXT|MiTV|Viasat Kino|viju\\+?|RELAX TVOE KINO)([^\\p{L}]|$)|^(Black|black|\\.black|red|\\.red|\\.red HD|magnat HD|Золотая коллекция|Екатерина Великая|Король Ральф)$');
const RULES: [TvCategory, RegExp][] = [
  // service / info lines of the playlist
  ['Інше', re('🛠|iptv\\.org\\.ua\\||index\\.m3u8|\\.m3u8$|^\\d+x\\d+_')],
  ['Новини', W('Рада|Новини|Novyny|News|24_NEWS|Еспресо|Espreso|Eспресо|Прямий|Pryamiy|ПРЯМИЙ|Пряміий|24 канал|5 канал|5 chan1|Канал 5|FREEДОМ|FREEDOM|FREE ДОМ|Freedom|Настоящее время|Current Time|DW|dw EN|Euronews|France 24|france24|BBC|CNN|TVP World|Belsat|ДОЖДЬ|Vzpravy|Obozrevatel|Апостроф|Apostrof|apostrof-mpeg2|Армія|Армия|Armiya|Army-TV|Front|Київ 24|Ми - Україна|Ми-Україна|МИ\\+ УКРАЇНА|my-ukraina|We-Ukraine|Т24|Про Факт|Правда ТУТ|Перший Кабельний|Конкурент|Mega live|Megogo live|Megogo Live|8 канал|8 Канал|8-channel|NEWS')],
  ['Дитячі', W('Мульт|Mult|mult|Cartoon|cartoon_classic|Cartoo|Nickelodeon|Disney|Kids|KIDS|Junior|Tiji|Gulli|Плюс Плюс|PlusPlus|ПлюсПлюс|Піксель|Пiксель|PIXEL|Карусель|karusel|Кнопка|СоюзМультфильм|Tom and Jerry|Чип и Дейл|В гостях у сказки|Ani|2x2|Масяня|Солнце|Уникум|Лапки|Супергерои|Детское|KinoKazka|КУС КУС|DuckTV|DuckTVplusHD_1080i_AAC\\.stream|Ёжик в тумане|FoxKids|МультКазки|Сказки')],
  ['Спорт', W('Sport|Sports|SPORTS|Спорт|Спорту|Setanta|setanta2|setanta3|Eurosport|eurosport1|Eurosport_2_HD|ESPN|Bein|UFC|Матч|МАТЧ|MATCH|Match_Football_1_HD|Match_Football_2_HD|Match_Football_3_HD|Football|Футбол|UPL\\.TV|PL\\.TV|NHL|Real Madrid|TOP Barca|Red Bull TV|FIGHTBOX|Бокс ТВ|Арена|Боец|БОЕЦ|X-Stream|UNBEATEN|AYM HD|CANAL MOTOR|Divi Sport|DIVISPORT|Sports Grid|PX SPORTS|sport m|Viasat_Sport|М СПОРТ|Фитнес|Ֆիթնես ՏՎ HD')],
  ['Релігійні', W('Глас|Надія|Надія/N\\.K\\.|Голос Надії|Радіо Марія|Hope FM|Emmanuil|Емануїл|Світло|Svitlo')],
  ['Освітні', W('English Club|English Class|LangLab|Освіта')],
  ['Музичні', W('Music|MUSIC|Музика|Музыка|МУЗІК|Muzvar|MuzTV|МузТВ|МузCOVERрадио|Musica|Música|MTV|M1|M2|Vidzone|Vidzone-Channel-1|Vidzone-Channel-2|Vidzone-Channel-3|Vidzone-Channel-4|Stingray Karaoke|Stingray Classic Rock|Stingray Classica|Stingray CMusic|Stingray DJAZZ|Stingray Easy Listening|Stingray Flashback 70s|Stingray Hit List|Stingray Holiday Hits|Stingray Hot Country|Stingray Nothin\' But 90s|Stingray Pop Adult|Stingray Remember the 80s|Stingray Rock Alternative|Stingray Romance Latino|Stingray Smooth Jazz|Stingray Soul Storm|Stingray Today\'s KPOP|Stingray Today\'s Latin Pop|Stingray Urban Beat|Qello|Karaoke|Радіо|Radio|РАДИО|FM|Kiss|Hits|hits|80s|90s|60s_70s|70-80|Afrobeats|Beat|BEAT|V2BEAT|Trace Urban|Шансон|Наше Ретро|Наше music|Дискотека|Disco|DJFM|NRJ|Nostalgie|Maximum|LuxFM|Хіт FM|Мелодія FM|Шлягер FM|PowerFM|АвтоРадіо|Lounge FM|Тиса FM|Київ FM|Sun FM|Radio Roks|Radio ROKS|Ух радіо|Тіса|Львівська Хвиля|Львівська хвиля|Happy Radio|Club 85|1MUS|7X MUSIC|Kronehit|TVM3|Groove|DeepHouse|RetroMusic|Retro_Music_Television|OldClip|TechnoDanceMusic|VB_GH_and_RandB|VB_EDH90sandDH90s|VBRusDancePops80-90|Песни о любви|CZM Music|Um! Music|Высоцкий|Последний концерт|Business Radio|Вuemme|Vuemme TV|Kiss Kiss|Rouge TV|POP World|Best of Dance|Fresh HD AM|Activa TV|InRating|ТНТ Music')],
  ['Хобі та відпочинок', W('Рибалка|Рыбалка|Rybalka|Ohota|oxotaribalka|Охота|Охотник|Дикая охота|Трофей|Trofey|6 соток|6 SOTOK|Дача|ДАЧА|Сад|Усадьба|Загородный|Авто|АВТО|Avto24|1-auto|Motorvision|Драйв|Horse|Avia Stream|Железная дорога|Киножелезо|Игра|Play 4 Fun|Домашние животные|Зоо|Зоопарк|Аквариум|Pes-i-ko|pes-i-ko|Пес и Ко|Терраса')],
  ['Стиль життя', W('Food|Кухня|КУХНЯ|Кулинар|Еда|ЕДА|Թավա ՏՎ HD|Travel|Travelxp|UTravel|Utravel|Fashion|fashion|Milady|Твоя Пара|Бігуді|Bigudi|Здоров|ЗЖ|Доктор|36\\.6|Relax|RELAX|Relaxon|Fireplace|Камин|КАМИН|Stingray Holidayscapes|Stingray Naturescape|Stingray Spa|Stingray The Spa|ZenLIFE|Пейзаж|Дожди|Подводный мир|Комната релакс|Зима|Ночь|Водопад|Лес|Огонь|Пляж|Тропики|Река|Джунгли|Горы|Озеро|Бассейн|Флора|Парк|Горная долина|Space Stream|Stream City|Свет вокруг|Beach|Дім|ДІМ|Будинок|Home|HGTN|Капучино|Наталі|Лале|Lale|Караван ТВ|Здоровое ТВ')],
  ['Пізнавальні', W('Discovery|DISCOVERY|DocuBox|National Geographic|NATIONAL GEOGRAPHIC|NAT\\.GEO|Nat Geo|Animal Planet|ANIMAL PLANET|History|vijuhistory|vijunature|viju Explore|viju Nature|viju History|Viasat History|Наука|Nauka|Nano|Нано|Нано ТВ|Terra|TERRA|Терра|Фауна|Fauna|Планета|planeta|Planet|OnePlanet|Живая планета|Моя планета|Explorers|explorers_hd|Da Vinci|TLC|Investigation|Совершенно Секретно|Машина Часу|Невигадані|Сварожичи|Svarozhichi|Nevigadani-Istoriyi|ECO TV|Eco-TV|Эко-ТВ|ЭКО система|Океан|Дикий|БОБЁР|RTG|Mega|MEGA|Мега|Т24|Катастрофы|ПАРАНОРМАЛЬНЫЙ АРХИВ|Мистецтво на війні|GoldLine Civilizations HD|Конспект')],
  ['Регіональні', W('Суспільне (Вінниця|Дніпро|Донбас|Житомир|Запоріжжя|Івано-Франківськ|Крим|Кропивницький|Луцьк|Львів|Миколаїв|Одеса|Полтава|Рівне|Суми|Тернопіль|Ужгород|УЖГОРОД|Харків|Херсон|Хмельницький|Черкаси|Чернівці|Чернігів|Київ)|СУСПІЛЬНЕ СУМИ|Київ|Kyiv|TRK-Kyiv|Kyiv-SD-mpeg2|Avers|Аверс|IRT|NTK|НТК|ТВА|tva|33 канал|Хмельницький|Кривий Ріг|Rivne|Рівне|ITV|Чернівецький|СК1|СK 1|Житомир|Ізмаіл|Одеса|PTV|Полтав|ГІТ|Луцьк|МТМ|Запоріжжя|ТрансМІСІЯ|Чорноморська|ATR|Lale HD|Перший західний|Перший Західний|Перший Подільський|Проскурів|TV7\\+|D1|Віта ТБ|Дніпро TV|ОТБ Галичина|РАІ|Март|Миргород|Відікон|Візит|Коломия|NLK|Первомайский|Репортер|Сфера ТВ')],
  ['Серіали', W('Serial|SERIAL|Сериал|Сериалы|Серіал|SERIAL HD|Series|SeriesTV|NOW Series|VideoSerial|VB-RusSerails|mirseriala|Мир сериала|Мир Сериала|Dizi|Дорама|ДОРАМА|Дорама HD|Сваты|Воронины|Ситком|MiniSeries|Ментовские войны|Улицы разбитых фонарей|Бригада|Лесник|Невский|Остров|Полицейский с Рублёвки|Бумажный дом|Еmergency Room|Emergency Room|Епік Драма|Epic Drama|Romanantika|КИНОСЕРИЯ|Киносерия|УНІАН\\.Серіал|Unian Series|TVIY SERIAL|ПёС \\+ ЛИХАЧ|НТВ Сериал|Комедийные сериалы|Криминальные Сериалы|RuSerial|Kernel TV Марвел сериалы HD|GoldLine Сериалы HD|Star Family|FX Life|Fox Life')],
  ['Розважальні', W('Квартал|Kvartal|ТЕТ|TET|2\\+2|Comedy Central|Gagsnetwork|Голые и cмешные|Пятница|piatnica|ТНТ|TNT|СТС|STS|Че!|Che TV|Zoom|ZOOM|Super\\+|super\\+|Супер\\+|К1|K1|К2|K2|ТВ3|ТВ-3|ТV 3|tv21|ТВ\\|21|TvBoom|Ю|Страна|Fan HD|FAN HD|Юмор|Гумор|ОЦЕ|Оце|OCE|ОЦЕ UA|RAZ 3|Reality|SHOT TV')],
  ['Фільми', re('\\((19|20)\\d\\d\\)|(^|[^\\p{L}])(19|20)\\d\\d([^\\p{N}]|$)|кино|кіно|kino|film|фильм|фільм|cinema|cine|movie|hollywood|bollywood|blockbuster|блокбастер|viasat|viju|tv ?1000|bcu|cineman|^mm |^kli |veles|^next |^eye |box (anime|apocalypse|cyber|fantasy|franchise|gangster|ghost|hybrid|mayday|memory|oscar|spy|western|zombie)|goldline|kernel tv|amedia|filmbox|bolt|star cinema|epic|4ever|enter-фільм|enter|scream|suspense|romance|romantic|drama|detective|amedia|fox|sony|a1|a2|plan b|trash|vhs|иллюзион|індій|индий|индия|india|zee-tv|мосфильм|mosfilm|комедия|комедийное|камеди|любимое|про любовь|лавстори|романтичное|романтика|остросюжетное|шокирующее|страшное|ужас|хит|премиальное|душевное|родное|наше|русский|советск|победа|патриот|военное|детектив|триллер|ретро|сапфир|еврокино|киносвидание|кинеко|kineko|кинохит|xit|action|relax tvoe kino|tvoe|kinowood|кіновуд|kinoliving|kinosweet|kinojam|kinoman|kinopremyera|kinosemya|kinomiks|kino jam|kinofans|kinolampa|kinoshnik|kinowalk|dvd|прокат|video_prokat|videoarsenal|видеокассета|фильмоскоп|кинотеатр|киноленpта|кинолента|кинотека|кинононстоп|кинозал|zal|kino zal|premium-\\d|premiere|прем|1filmax|2filmax|filmax|tdm tv|timeless|feniks|феникс|start (air|world)|старт|sumiko|tv xxi|xxi|flixsnip|detectivejam|familyjam|kion|красная линия|наш кино|кинороман|кинопоказ|ккино|сезон|без границ|смотрим|crime|prisons|young blood|ms crime|time ?to ?(movie|horror)|movietoper|real state films|bossfilm|vhs forever|vhs power|blockbusters time|zubrilom|zumibox|video channel|videovk|katastroff|legion tv|maslorub|noir|нуар|cinemax|dom kino|дом кино|navo|volia cine|воля cine|cine\\+')],
];

/** Source categories (group-title of an imported playlist) that say what the channels are. */
const GROUP_RULES: [RegExp, TvCategory][] = [
  [re('children|kids|дит|дет|мульт|cartoon'), 'Дитячі'],
  [re('sport|спорт'), 'Спорт'],
  [re('music|музи|музы|радіо|радио|radio'), 'Музичні'],
  [re('news|новин|новост|інформ|информ'), 'Новини'],
  [re('серіал|сериал|serial|series'), 'Серіали'],
  [re('kino|кіно|кино|фільм|фильм|film|movie|cinema'), 'Фільми'],
  [re('пізнав|познав|docu|документ|science|наук'), 'Пізнавальні'],
  [re('relax|релакс|кухн|кулін|кулин|food|travel|подорож|lifestyle'), 'Стиль життя'],
  [re('hobby|хобі|хобби|рибал|рыбал|охот|полюв|авто'), 'Хобі та відпочинок'],
  [re('розваж|развлек|entertain|гумор|юмор|comedy'), 'Розважальні'],
  [re('регіон|регион|regional|local'), 'Регіональні'],
  [re('релігі|религ|relig|christian|church|церк'), 'Релігійні'],
  [re('освіт|образов|educat|навчан|обучен'), 'Освітні'],
  [re('USA|Великобританія|🇺🇸|🇬🇧|🇵🇱|🇩🇪|🇫🇷|🇮🇹|🇪🇸|foreign|іноземн|зарубіж|international|world'), 'Іноземні'],
];

const GENERAL_UA = W('1\\+1|1\\+1 Ukraine|1\\+1 Marafon|Інтер|Iнтер|Интер|INTER|ICTV|СТБ|STB|Україна|Перший|ПЕРШИЙ|Pershyy|UA:Перший|1 HD|2 HD|НТН|NTN|N CHANNEL|ТБ HD|CTV|Канал HD|Континент|Continente|Сонце|Просто Украина|Світ\\+|Перший HD|Суспільне Перший|Суспільне Культура|Suspilne:Kultura|Megogo')
const FOREIGN = new RegExp('🇬🇪|🇪🇸| GEO$|imedi|rustavi|postv|tvpirveli|arirang|[\\u0530-\\u058F]|Polar|POLAR|Kujawy|Torun|BRNO|Ocko|Elektrika|JC1|STV HD|KO TV|Ararat|ITC|Bari|PBS|WCCA|Orange TV|Key TV|Atlanta|New Orleans|Beach TV|30A|Nothing Scripted|Time Line|TVP Polonia|OTV \\(Латвия\\)|KZ|\\[it\\]|Turkmen|Noroeste|NORTEvisión|Punt 3|Onda Valencia|STZ Telebista|XPTV1|Factoria|Бел 3', 'u');

export function tvCategoryFor(e: Pick<M3uEntry, 'name' | 'attributes' | 'directives'>): TvCategory {
  const name = e.name.trim();
  const group = entryGroup(e as M3uEntry) ?? '';
  if (group !== DEFAULT_CATEGORY && (TV_CATEGORIES as readonly string[]).includes(group)) return group as TvCategory;
  if (YEAR.test(name) && !/Док\.фільм/.test(name)) return 'Фільми';
  if (/viju ?(Explore|Nature|History)|vijuhistory|vijunature/i.test(name)) return 'Пізнавальні';
  if (/VIJU\+SPORT|CineMan Фитнес/i.test(name)) return 'Спорт';
  if (MOVIE_BRAND.test(name)) return RULES.find(([c]) => c === 'Серіали')![1].test(name) || /Доктор|Сериал/i.test(name) ? 'Серіали' : 'Фільми';
  if (FOREIGN.test(name) && !RULES.slice(1, 8).some(([, r]) => r.test(name))) return 'Іноземні';
  for (const [cat, r] of RULES) if (r.test(name)) return cat;
  if (GENERAL_UA.test(name)) return 'Загальні';
  for (const [r, cat] of GROUP_RULES) if (r.test(group)) return cat;
  const country = (e.attributes['tvg-country'] ?? '').toUpperCase();
  if (country && country !== 'UA') return 'Іноземні';
  return 'Інше';
}
