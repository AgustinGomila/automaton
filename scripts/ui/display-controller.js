import {t} from './i18n.js';
import {rulesLoader} from '../config/rules-loader.js';
import {formatNeighborCounts} from '../config/rules.js';
import {Cell3D} from '../config/rules3d.js';
import {SpecialEngineManager, WolframDirection} from '../core/engines/special-engine-manager.js';
import {NeighborhoodType, WrapMode} from '../core/neighborhood-calculator.js';
import {getModePalette, PaletteMode} from '../config/mode-palettes.js';
import {formatLeniaRule, formatWorld, GROWTH_NAMES, KERNEL_NAMES} from '../config/lenia-rules.js';

/**
 * DisplayController — Gestiona todas las actualizaciones del DOM informativo.
 *
 * Responsabilidad: renderizar en el DOM el estado actual del autómata:
 * cabecera, reglas, vecindad, estadísticas, coordenadas y modo de dibujo.
 *
 * No conoce eventos de usuario, canvas ni motores especiales directamente:
 * obtiene el modo activo y la info del engine via automaton.getActiveEngineInfo().
 */
class DisplayController {
    /**
     * @param {CellularAutomaton} automaton
     * @param {{ pattern, key, rotation }} patternState
     */
    constructor(automaton, patternState) {
        this.automaton = automaton;
        this._patternState = patternState || {pattern: null, key: null, rotation: 0};
    }

    // =========================================
    // CABECERA / REGLAS / VECINDAD
    // =========================================

    updateHeaderInfo() {
        const {mode, info} = this.automaton.getActiveEngineInfo();
        const wrap = this._wrapSymbol();
        const M = SpecialEngineManager.MODES;

        switch (mode) {
            case M.RD2D:
                this._setTitle(t('app.title.rd2d'));
                this._setH1('fas fa-border-style', t('header.title', {ruleName: 'RD-2D'}));
                this._setRulesSpecific(`
                    <p><span class="rd2d-states"><i class="fas fa-cube"></i> ${t('rd2d.states.label')}:</span> 16 [N,S,E,W]</p>
                    <p><span class="rd2d-rule"><i class="fas fa-project-diagram"></i> ${t('rd2d.rule.label')}:</span> XOR(${t('rd2d.neighbors')})</p>
                `);
                this._setNeighborhoodText(t('rd2d.neighborhood', {wrap}));
                break;

            case M.WOLFRAM: {
                const binary = Number(info.rule).toString(2).padStart(8, '0');
                const dirSymbol = info.direction === WolframDirection.VERTICAL ? '↓' : '→';
                const dirText = t(info.direction === WolframDirection.VERTICAL ? 'wolfram.vertical.short' : 'wolfram.horizontal.short');
                const dirAxis = info.direction === WolframDirection.VERTICAL ? 'v' : 'h';
                this._setTitle(t('app.title.wolfram', {rule: info.rule}));
                this._setH1('fas fa-dice', t('header.title', {ruleName: `Wolfram R${info.rule}`}));
                this._setRulesSpecific(`
                    <p><span class="wolfram-rule"><i class="fas fa-hashtag"></i> ${t('config.rule')}</span> ${info.rule}</p>
                    <p><span class="wolfram-binary"><i class="fas fa-binary"></i> ${t('wolfram.binary')}</span> ${binary}</p>
                    <p><span class="wolfram-direction"><i class="fas fa-arrows-alt-${dirAxis}"></i> ${t('wolfram.direction')}:</span> ${dirText} ${dirSymbol}</p>
                    <p class="notation">${t('wolfram.progress')} <span class="highlight">${info.progress}/${info.max}</span></p>
                `);
                this._setNeighborhoodText(t('wolfram.neighborhood', {wrap}));
                break;
            }

            case M.TRIANGLE: {
                const binary = Number(info.rule).toString(2).padStart(8, '0');
                this._setTitle(t('app.title.triangle', {rule: info.rule}));
                this._setH1('fa-solid fa-play', t('header.title', {ruleName: `ETA R${info.rule}`}));
                this._setRulesSpecific(`
                    <p><span class="triangle-rule"><i class="fas fa-hashtag"></i> ${t('config.rule')}</span> ${info.rule}</p>
                    <p class="notation">${t('wolfram.binary')} <span class="highlight">${binary}</span></p>
                `);
                this._setNeighborhoodText(t('triangle.neighborhood'));
                break;
            }

            case M.LANGTON: {
                const antLabel = info.antCount > 0
                    ? `${info.antCount} ${t('langton.preset')}`
                    : t('langton.custom');
                this._setTitle(t('app.title.langton', {rule: info.rule}));
                this._setH1('fas fa-bug', t('header.title', {ruleName: `Langton "${info.rule}"`}));
                this._setRulesSpecific(`
                    <p><span class="langton-rule"><i class="fas fa-code"></i> ${t('langton.rule')}</span> ${info.rule}</p>
                    <p><span class="langton-colors"><i class="fas fa-palette"></i> ${t('langton.header.colors')}:</span> ${info.numColors}</p>
                    <p><span class="langton-ants"><i class="fas fa-bug"></i> ${t('langton.antCount')}</span> ${antLabel}</p>
                `);
                this._setNeighborhoodText(t('langton.neighborhood', {wrap}));
                break;
            }

            case M.WIREWORLD: {
                // Leyenda con los colores de la paleta elegida para WireWorld
                const ww = getModePalette(PaletteMode.WIREWORLD);
                this._setTitle(t('app.title.wireworld'));
                this._setH1('fas fa-bolt', t('header.title', {ruleName: 'WireWorld'}));
                this._setRulesSpecific(`
                    <p><span style="color:${ww.conductor}"><i class="fas fa-minus"></i> ${t('wireworld.conductor')}</span> → ${t('wireworld.head_if')}</p>
                    <p><span style="color:${ww.head}"><i class="fas fa-circle"></i> ${t('wireworld.head')}</span> → ${t('wireworld.tail')}</p>
                    <p><span style="color:${ww.tail}"><i class="fas fa-circle"></i> ${t('wireworld.tail')}</span> → ${t('wireworld.conductor')}</p>
                `);
                this._setNeighborhoodText(t('wireworld.neighborhood', {wrap}));
                break;
            }

            case M.ULAM_WARBURTON:
                this._setTitle(t('app.title.uw'));
                this._setH1('fas fa-snowflake', t('header.title', {ruleName: 'Ulam-Warburton'}));
                this._setRulesSpecific(`
                    <p><span class="birth"><i class="fas fa-seedling"></i> ${t('header.rules.birth')}</span> 1 ${t('header.rules.neighbors')}</p>
                    <p><span class="survival"><i class="fas fa-heart"></i> ${t('header.rules.survival')}</span> 1-4 ${t('header.rules.neighbors')}</p>
                `);
                this._setNeighborhoodText(t('uw.neighborhood', {wrap}));
                break;

            case M.GENERATIONS: {
                const gi = info;
                this._setTitle(t('app.title.generations', {rule: gi.ruleString}));
                this._setH1('fas fa-layer-group', t('header.title', {ruleName: `Generations ${gi.ruleString}`}));
                this._setRulesSpecific(`
                    <p><span class="birth"><i class="fas fa-seedling"></i> ${t('header.rules.birth')}</span> ${gi.birth.join(', ')} ${t('header.rules.neighbors')}</p>
                    <p><span class="survival"><i class="fas fa-heart"></i> ${t('header.rules.survival')}</span> ${gi.survival.join(', ')} ${t('header.rules.neighbors')}</p>
                    <p class="notation">${t('header.rules.notation')} <span class="highlight">${gi.ruleString}</span></p>
                `);
                this._setNeighborhoodText(t('header.neighborhood', {
                    type: this.automaton.neighborhoodType === NeighborhoodType.MOORE ? 'Moore' : 'Neumann',
                    radius: this.automaton.neighborhoodRadius,
                    wrap
                }));
                break;
            }

            case M.HEXAGONAL: {
                const hi = info;
                this._setTitle(t('app.title.hex', {rule: hi?.ruleString ?? ''}));
                this._setH1('fas fa-hexagon', t('header.title', {ruleName: `Hex ${hi?.ruleString ?? ''}`}));
                this._setRulesSpecific(`
                    <p><span class="birth"><i class="fas fa-seedling"></i> ${t('header.rules.birth')}</span> ${hi?.birth?.join(', ') ?? ''} ${t('header.rules.neighbors')}</p>
                    <p><span class="survival"><i class="fas fa-heart"></i> ${t('header.rules.survival')}</span> ${hi?.survival?.join(', ') ?? ''} ${t('header.rules.neighbors')}</p>
                    <p class="notation">${t('header.rules.notation')} <span class="highlight">${hi?.ruleString ?? ''}</span></p>
                `);
                this._setNeighborhoodText(t('hex.neighborhood', {wrap}));
                break;
            }

            case M.CA3D: {
                const ci = info ?? {cell: Cell3D.CUBE, ruleString: '', states: 2, neighborhood: 'M', size: 0};
                const pyramid = ci.cell === Cell3D.PYRAMID;
                // Cubos S/B/C/N; pirámides B…/S…, con los conteos en dígitos sueltos
                const [survive = '', birth = ''] = pyramid
                    ? ci.ruleString.split('/').reverse().map(part => [...part.slice(1)].join(','))
                    : ci.ruleString.split('/');
                const list = (v) => v ? v.replaceAll(',', ', ') : '—';
                this._setTitle(t('app.title.ca3d', {rule: ci.ruleString}));
                this._setH1('fas fa-cube', t('header.title', {ruleName: `3D ${ci.ruleString}`}));
                this._setRulesSpecific(`
                    <p><span class="survival"><i class="fas fa-heart"></i> ${t('header.rules.survival')}</span> ${list(survive)} ${t('header.rules.neighbors')}</p>
                    <p><span class="birth"><i class="fas fa-seedling"></i> ${t('header.rules.birth')}</span> ${list(birth)} ${t('header.rules.neighbors')}</p>
                    <p><span class="ca3d-states"><i class="fas fa-layer-group"></i> ${t('ca3d.states')}</span> ${ci.states}</p>
                    <p class="notation">${t('header.rules.notation')} <span class="highlight">${ci.ruleString}</span></p>
                `);
                this._setNeighborhoodText(this._ca3dNeighborhoodText(ci));
                break;
            }

            case M.LENIA:
            case M.LENIA3D: {
                const p = info?.params;
                if (!p) break;
                const rule = formatLeniaRule(p);
                this._setTitle(t(info.size ? 'app.title.lenia3d' : 'app.title.lenia', {rule}));
                this._setH1('fas fa-bacterium', t('header.title', {ruleName: `Lenia${info.size ? ' 3D' : ''} R=${p.R}`}));
                this._setRulesSpecific(`
                    <p><span class="lenia-kernel"><i class="fas fa-bullseye"></i> ${t('lenia.kernel')}</span> R=${p.R} · b=${p.bText} · ${t(`lenia.kn.${KERNEL_NAMES[p.kn]}`)}</p>
                    <p><span class="lenia-growth"><i class="fas fa-seedling"></i> ${t('lenia.growth')}</span> μ=${p.m} · σ=${p.s} · ${t(`lenia.gn.${GROWTH_NAMES[p.gn]}`)}</p>
                    <p><span class="lenia-time"><i class="fas fa-clock"></i> ${t('lenia.time')}</span> T=${p.T} (dt=1/${p.T})</p>
                `);
                this._setNeighborhoodText(this._leniaNeighborhoodText(info));
                break;
            }

            default: { // STANDARD
                const selector = document.getElementById('ruleSelector');
                if (!selector) break;
                const ruleKey = selector.value;
                if (rulesLoader.RULES?.[ruleKey]) this.updateRuleInfo(rulesLoader.RULES[ruleKey]);
                break;
            }
        }

        this.updateNeighborhoodInfo();
    }

    updateRuleInfo(rule) {
        if (!document.getElementById('rulesSpecific')) return;

        // Notación con la vecindad activa (B3/S23, o HROT con radio > 1); listas con
        // rangos para que una regla de vecindad grande no sean decenas de números
        const notation = this.automaton.formatRule(rule.birth, rule.survival);
        const list = values => formatNeighborCounts(values, Infinity, ', ');
        this._setRulesSpecific(`
            <p><span class="birth"><i class="fas fa-seedling"></i> ${t('header.rules.birth')}</span> ${list(rule.birth)} ${t('header.rules.neighbors')}</p>
            <p><span class="survival"><i class="fas fa-heart"></i> ${t('header.rules.survival')}</span> ${list(rule.survival)} ${t('header.rules.neighbors')}</p>
            <p class="notation">${t('header.rules.notation')} <span class="highlight">${notation}</span></p>
        `);
        this._setTitle(`${t('app.title')} - ${rule.name} ${notation}`);
        this._setH1('fas fa-cogs', t('header.title', {ruleName: rule.name}));

        const nType = this.automaton.neighborhoodType;
        const type = nType === NeighborhoodType.MOORE ? 'Moore' : nType === NeighborhoodType.NEUMANN ? 'Neumann' : t('config.neighborhood.custom.short');
        const radius = this.automaton.neighborhoodRadius;
        const wrap = this._wrapSymbol();
        this._setNeighborhoodText(t('header.neighborhood', {type, radius, wrap}));
    }

    updateNeighborhoodInfo() {
        const el = document.getElementById('neighborhoodInfo');
        if (!el || !this.automaton) return;

        const wrap = this._wrapSymbol();
        const M = SpecialEngineManager.MODES;

        const templates = {
            [M.WOLFRAM]: `<i class="fas fa-dice"></i> ${t('wolfram.neighborhood', {wrap})}`,
            [M.RD2D]: `<i class="fas fa-border-style"></i> ${t('rd2d.neighborhood', {wrap})}`,
            [M.TRIANGLE]: `<i class="fa-solid fa-play"></i> ${t('triangle.neighborhood', {wrap})}`,
            [M.HEXAGONAL]: `<i class="fas fa-hexagon"></i> ${t('hex.neighborhood', {wrap})}`,
            [M.ULAM_WARBURTON]: `<i class="fas fa-snowflake"></i> ${t('uw.neighborhood', {wrap})}`,
        };

        const mode = this.automaton.specialMode;
        if (mode === M.LENIA || mode === M.LENIA3D) {
            const engine = mode === M.LENIA ? this.automaton.leniaEngine : this.automaton.lenia3dEngine;
            const li = engine?.getInfo();
            el.innerHTML = `<i class="fas fa-bacterium"></i> ${li?.params ? this._leniaNeighborhoodText(li) : ''}`;
        } else if (mode === M.CA3D) {
            const ci = this.automaton.ca3dEngine?.getInfo();
            el.innerHTML = `<i class="fas fa-cube"></i> ${ci ? this._ca3dNeighborhoodText(ci) : ''}`;
        } else if (templates[mode]) {
            el.innerHTML = templates[mode];
        } else if (this.automaton.neighborhoodType === NeighborhoodType.CUSTOM) {
            const n = this.automaton.core?.neighborhood?.getInfo()?.neighborCount ?? 0;
            el.innerHTML = `<i class="fas fa-th"></i> ${t('header.neighborhood.custom', {n, wrap})}`;
        } else {
            const type = this.automaton.neighborhoodType === NeighborhoodType.MOORE ? 'Moore' : 'Neumann';
            const radius = this.automaton.neighborhoodRadius;
            el.innerHTML = `<i class="fas fa-crosshairs"></i> ${t('header.neighborhood', {type, radius, wrap})}`;
        }
    }

    // =========================================
    // ESTADÍSTICAS Y COORDENADAS
    // =========================================

    updateStats(stats) {
        const genEl = document.getElementById('generation');
        const popEl = document.getElementById('population');
        const densEl = document.getElementById('density');
        if (!genEl || !popEl || !densEl) return;

        genEl.textContent = (stats.generation || 0).toLocaleString();
        popEl.textContent = (stats.population || 0).toLocaleString();
        densEl.textContent = `${stats.density || 0}%`;
    }

    updateMouseCoords(x, y) {
        const coords = document.getElementById('mouseCoords');
        if (!coords) return;
        coords.textContent = (typeof x === 'object' && x.q !== undefined)
            ? `Q: ${x.q}, R: ${x.r}`
            : t('header.coords', {x, y});
    }

    // =========================================
    // MODO DE DIBUJO
    // =========================================

    updateDrawModeIndicator() {
        const indicator = document.getElementById('drawModeIndicatorModal');
        if (indicator) {
            if (this._patternState.pattern) {
                indicator.className = 'pattern-mode-indicator pattern-selected';
                indicator.textContent = t('mode.pattern', {name: this._patternState.pattern.name});
            } else {
                indicator.className = 'pattern-mode-indicator free-draw';
                indicator.textContent = t('mode.freeDraw');
            }
        }
    }

    // =========================================
    // PRIVADOS — escritura DOM
    // =========================================

    _setTitle(text) {
        document.title = text;
    }

    _setH1(iconClass, text) {
        const h1 = document.querySelector('h1');
        if (h1) h1.innerHTML = `<i class="${iconClass}"></i> ${text}`;
    }

    _setRulesSpecific(html) {
        const el = document.getElementById('rulesSpecific');
        if (el) el.innerHTML = html;
    }

    _setNeighborhoodText(text) {
        const el = document.getElementById('neighborhoodText');
        if (el) el.textContent = text;
    }

    /** Vecindad, volumen y bordes (∞ toroidal, □ cerrado) del modo 3D. */
    _ca3dNeighborhoodText(info) {
        const key = info.cell !== Cell3D.CUBE ? info.cell : info.neighborhood === 'VN' ? 'vn' : 'moore';
        return t(`ca3d.neighborhood.${key}`, {
            size: info.size,
            wrap: info.wrap === false ? '□' : '∞'
        });
    }

    /**
     * Lenia: núcleo radial de R celdas, tamaño del mundo y sus bordes (por eje).
     * `size` es el lado del cubo, solo en 3D.
     */
    _leniaNeighborhoodText(info) {
        const wrap = info.wrapX
            ? (info.wrapY ? WrapMode.BOTH : WrapMode.HORIZONTAL)
            : (info.wrapY ? WrapMode.VERTICAL : WrapMode.NONE);
        return t('lenia.neighborhood', {
            R: info.params.R,
            n: info.kernelTaps.toLocaleString(),
            size: info.size ? `${info.size}³` : formatWorld(info),
            wrap: t(`config.wrap.${wrap}`).toLowerCase()
        });
    }

    _wrapSymbol() {
        const mode = this.automaton.wrapMode;
        const symbols = {
            [WrapMode.BOTH]: '∞',
            [WrapMode.HORIZONTAL]: '↔',
            [WrapMode.VERTICAL]: '↕',
            [WrapMode.NONE]: '□',
        };
        return symbols[mode] ?? '∞';
    }

    destroy() {
        this.automaton = null;
    }
}

export {DisplayController};