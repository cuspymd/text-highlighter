# UI Terminology

One name per thing the user sees, in every locale, the settings page, the
onboarding page, the popup and the guide (`docs/guide/`). Mixed names made the
same bar read as several different features - "control UI", "controls",
"palette", "color list", "highlight palette" - and named a setting after
something it does not control.

Code identifiers and storage keys keep their old names (`selectionControlsVisible`,
`showControlsOnSelection`, `.text-highlighter-controls`, the guide anchor
`#add-control-ui`). Renaming them would break stored settings, sync and external
links; only the words shown to users follow this table.

## Terms

| Thing | ko | en | ja | zh | es | pt | ru | de | fr | it |
|---|---|---|---|---|---|---|---| --- | --- | --- |
| Pen icon shown next to selected text | 선택 아이콘 | selection icon | 選択アイコン | 选择图标 | icono de selección | ícone de seleção | значок маркера | Auswahlsymbol | icône de sélection | icona di selezione |
| Bar of color buttons (both kinds below) | 색상 팔레트 (repeated: 팔레트) | color palette (palette) | カラーパレット (パレット) | 调色板 | paleta de colores (paleta) | paleta de cores (paleta) | палитра | Farbpalette | palette de couleurs (palette) | tavolozza dei colori (tavolozza) |
| Browser menu on right-click | 우클릭 메뉴 | right-click menu | 右クリックメニュー | 右键菜单 | menú contextual | menu de contexto | контекстное меню | Kontextmenü | menu contextuel | menu contestuale |
| Extension button in the browser toolbar | 툴바 아이콘 | toolbar icon | ツールバーアイコン | 工具栏图标 | icono de la barra de herramientas | ícone da barra de ferramentas | значок на панели инструментов | Symbol in der Symbolleiste | icône de la barre d'outils | icona della barra degli strumenti |
| Switch in the popup that turns Marks off for one site | 이 사이트에서 Marks 사용 | Use Marks on this site | このサイトでMarksを使う | 在此网站上使用 Marks | Usar Marks en este sitio | Usar o Marks neste site | Использовать Marks на этом сайте | Marks auf dieser Website verwenden | Utiliser Marks sur ce site | Usa Marks su questo sito |
| Settings section listing those sites | 꺼진 사이트 | Turned-off Sites | オフにしたサイト | 已关闭的网站 | Sitios desactivados | Sites desativados | Отключённые сайты | Ausgeschaltete Websites | Sites désactivés | Siti disattivati |
| Pages list toolbar button that groups the list by site | 사이트별로 묶어 보기 | Group by site | サイト別にまとめて表示 | 按网站分组显示 | Agrupar por sitio | Agrupar por site | Группировать по сайтам | Nach Website gruppieren | Regrouper par site | Raggruppa per sito |

ru uses "значок маркера" rather than a literal "selection icon": in Russian
"выделение" means both selection and highlight, so a literal term is ambiguous.
es, pt, ru, de, fr and it use their language's ordinary name for the right-click menu.
fr calls a highlight "surlignage" (verb "surligner") and addresses the user
as "vous"; it calls a highlight "evidenziazione" (verb "evidenziare") and
addresses the user as "tu".

## The two palettes

The palette opened from the selection icon and the one opened by clicking a
highlight are the same component; the second adds a delete (trash) button. They
share the one name. Where the difference matters, say how it was opened instead
of inventing a second name:

- "the palette opened by clicking a highlight has a trash button"
- not "the highlight palette" / "the controls" / "the color list"

## Do not use

- control UI, controls, controller, control panel (for either palette)
- color list, highlight palette (for the palette)
- highlighter icon, highlight icon (for the selection icon)
- context menu in ko/en/ja/zh (use the right-click menu term)

## The setting

"Show Selection Icon on Text Selection" (`showControlsOnSelection`) turns only
the selection icon off. Clicking a highlight still opens its palette, and mobile
has no such switch - the icon is always shown there. Copy describing the setting
must not imply it hides the palette.

## Turning Marks off for a site

The popup switch "Use Marks on this site" (`disabledSites` in local storage,
never synced) hides the selection icon, the palette and the page's highlights on
that site. It does not delete highlights: they stay saved and come back when the
switch is turned on again, from the popup or from "Turned-off Sites" in
settings. Copy must not say that turning a site off removes its highlights.
