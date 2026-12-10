// Texte der Overwolf-App (apps/overwolf-app), Namensraum companion.*.
//
// Reine Datei ohne React; die App bundelt sie direkt. Die Website nutzt keinen
// dieser Schluessel und bindet die Datei seit 10.12.2026 nicht mehr in ihr
// Woerterbuch (i18n-dict.ts) ein — vorher kamen die 262 Eintraege in den
// Browser jeder Seite mit. Gleicher Wortlaut wie die Seite: deren Schluessel
// stehen bei den Eintraegen in Klammern.
// Platzhalter {n} ersetzt der Aufrufer.

const t6 = (de: string, en: string, ko: string, zh: string, es: string, fr: string) => ({ de, en, ko, zh, es, fr });

export const COMPANION_TRANSLATIONS = {
  'companion.tab.comps': t6('Comps', 'Comps', '조합', '阵容', 'Composiciones', 'Compos'),
  'companion.tab.tools': t6('Werkzeuge', 'Tools', '도구', '工具', 'Herramientas', 'Outils'),
  'companion.tab.profile': t6('Profil', 'Profile', '프로필', '个人资料', 'Perfil', 'Profil'),
  'companion.tab.settings': t6('Einstellungen', 'Settings', '설정', '设置', 'Ajustes', 'Paramètres'),

  'companion.comps.search': t6('Comp suchen', 'Search comp', '조합 검색', '搜索阵容', 'Buscar composición', 'Chercher une compo'),
  'companion.comps.pin': t6('Anheften', 'Pin', '고정', '固定', 'Fijar', 'Épingler'),
  'companion.comps.unpin': t6('Lösen', 'Unpin', '고정 해제', '取消固定', 'Quitar', 'Détacher'),
  'companion.comps.games': t6('Spiele', 'Games', '게임', '场次', 'Partidas', 'Parties'),
  'companion.comps.avg': t6('Ø Platz', 'Avg place', '평균 순위', '平均名次', 'Posición media', 'Place moy.'),
  'companion.comps.top4': t6('Top 4', 'Top 4', '톱 4', '前四', 'Top 4', 'Top 4'),
  'companion.comps.win': t6('Sieg', 'Win', '1등', '吃鸡', 'Victoria', 'Victoire'),
  'companion.comps.open': t6('Auf metastats.gg öffnen', 'Open on metastats.gg', 'metastats.gg에서 열기', '在 metastats.gg 打开', 'Abrir en metastats.gg', 'Ouvrir sur metastats.gg'),

  'companion.tools.recipes': t6('Item-Rezepte', 'Item recipes', '아이템 조합법', '装备合成', 'Recetas de objetos', 'Recettes d’objets'),
  'companion.recipes.items': t6('Items', 'Items', '아이템', '装备', 'Objetos', 'Objets'),
  'companion.recipes.spatula': t6('Mit Spatula', 'With Spatula', '뒤집개 조합', '金铲铲合成', 'Con Espátula', 'Avec Spatule'),
  'companion.recipes.pan': t6('Mit Bratpfanne', 'With Frying Pan', '프라이팬 조합', '金锅锅合成', 'Con Sartén', 'Avec Poêle'),
  'companion.tools.odds': t6('Shop-Chancen', 'Shop odds', '상점 확률', '商店概率', 'Probabilidades de tienda', 'Probabilités de boutique'),
  'companion.tools.level': t6('Stufe', 'Level', '레벨', '等级', 'Nivel', 'Niveau'),
  'companion.tools.levelPlan': t6('Stufenplan', 'Level plan', '레벨 계획', '升级计划', 'Plan de niveles', 'Plan de niveaux'),
  'companion.tools.copies': t6('Kopien je Unit', 'Copies per unit', '유닛당 개수', '每个弈子数量', 'Copias por unidad', 'Exemplaires par unité'),
  'companion.tools.cost': t6('Kosten', 'Cost', '비용', '费用', 'Coste', 'Coût'),

  // Levelplan: dieselben Texte wie tft.comp.levelling.* der Homepage.
  'companion.levelling.reroll': t6('Level {n} Reroll', 'Level {n} reroll', '{n}레벨 리롤', '{n} 级 Reroll', 'Reroll en nivel {n}', 'Reroll au niveau {n}'),
  'companion.levelling.fast': t6('Schnell auf Level {n}', 'Fast to level {n}', '빠르게 {n}레벨', '快速 {n} 级', 'Subir rápido a nivel {n}', 'Montée rapide au niveau {n}'),
  'companion.levelling.standard': t6('Standard-Kurve', 'Standard curve', '표준 진행', '标准节奏', 'Curva estándar', 'Courbe standard'),
  'companion.plan.avgLevel': t6('Ø Endstufe', 'Avg final level', '평균 최종 레벨', '平均最终等级', 'Nivel final medio', 'Niveau final moy.'),
  'companion.plan.threeStar': t6('3-Sterne-Ziel', '3-star target', '3성 목표', '三星目标', 'Objetivo 3 estrellas', 'Objectif 3 étoiles'),

  'companion.profile.placeholder': t6('Name#Tag', 'Name#Tag', '이름#태그', '名称#标签', 'Nombre#Tag', 'Nom#Tag'),
  'companion.profile.search': t6('Suchen', 'Search', '검색', '搜索', 'Buscar', 'Rechercher'),
  'companion.profile.notFound': t6('Spieler nicht gefunden', 'Player not found', '플레이어를 찾을 수 없음', '未找到玩家', 'Jugador no encontrado', 'Joueur introuvable'),
  'companion.profile.unranked': t6('Ohne Rang', 'Unranked', '랭크 없음', '无段位', 'Sin clasificar', 'Non classé'),
  'companion.profile.place': t6('Platz', 'Place', '순위', '名次', 'Puesto', 'Place'),
  'companion.profile.me': t6('Ich', 'Me', '나', '我', 'Yo', 'Moi'),

  'companion.settings.pinned': t6('Comp-Overlay im Spiel', 'In-game comp overlay', '게임 내 조합 오버레이', '游戏内阵容浮窗', 'Superposición de composición', 'Superposition de compo en jeu'),
  'companion.settings.shop': t6('Shop-Markierung', 'Shop highlight', '상점 강조', '商店高亮', 'Resaltar tienda', 'Surbrillance boutique'),
  'companion.settings.matchups': t6('Nächster Gegner', 'Next opponent', '다음 상대', '下一个对手', 'Próximo rival', 'Prochain adversaire'),
  'companion.settings.share': t6('Brett-Daten für Statistiken teilen', 'Share board data for statistics', '통계용 보드 데이터 공유', '分享棋盘数据用于统计', 'Compartir datos del tablero para estadísticas', 'Partager les données du plateau pour les statistiques'),
  'companion.settings.language': t6('Sprache', 'Language', '언어', '语言', 'Idioma', 'Langue'),
  'companion.settings.hotkey': t6('Fenster ein/aus', 'Show/hide window', '창 표시/숨기기', '显示/隐藏窗口', 'Mostrar/ocultar ventana', 'Afficher/masquer la fenêtre'),
  'companion.settings.region': t6('Region der Daten', 'Data region', '데이터 지역', '数据区域', 'Región de datos', 'Région des données'),
  'companion.settings.allRegions': t6('Alle Regionen', 'All regions', '모든 지역', '所有区域', 'Todas las regiones', 'Toutes les régions'),
  'companion.settings.west': t6('Westen', 'West', '서부', '西部', 'Oeste', 'Ouest'),
  'companion.settings.asia': t6('Asien', 'Asia', '아시아', '亚洲', 'Asia', 'Asie'),
  'companion.settings.moveOverlay': t6('Gegner-Overlay verschieben', 'Move opponent overlay', '상대 오버레이 이동', '移动对手浮窗', 'Mover superposición de rivales', 'Déplacer la superposition des adversaires'),
  'companion.settings.move': t6('Verschieben', 'Move', '이동', '移动', 'Mover', 'Déplacer'),
  'companion.settings.resetPos': t6('Zurücksetzen', 'Reset', '초기화', '重置', 'Restablecer', 'Réinitialiser'),

  'companion.overlay.target': t6('Ziel-Aufstellung', 'Target board', '목표 배치', '目标站位', 'Tablero objetivo', 'Placement cible'),
  'companion.overlay.opponents': t6('Gegner', 'Opponents', '상대', '对手', 'Rivales', 'Adversaires'),

  'companion.tab.units': t6('Units', 'Units', '유닛', '弈子', 'Unidades', 'Unités'),
  'companion.tab.items': t6('Items', 'Items', '아이템', '装备', 'Objetos', 'Objets'),
  'companion.tab.early': t6('Early Game', 'Early Game', '초반', '前期', 'Early Game', 'Early Game'),
  'companion.tab.history': t6('Match History', 'Match History', '전적', '对局记录', 'Historial', 'Historique'),

  'companion.common.back': t6('Zurück', 'Back', '뒤로', '返回', 'Volver', 'Retour'),
  'companion.common.noData': t6('Keine Daten', 'No data', '데이터 없음', '暂无数据', 'Sin datos', 'Aucune donnée'),
  'companion.common.all': t6('Alle', 'All', '전체', '全部', 'Todas', 'Toutes'),

  'companion.comps.details': t6('Details', 'Details', '상세', '详情', 'Detalles', 'Détails'),
  'companion.comps.board': t6('Aufstellung', 'Positioning', '배치', '站位', 'Posicionamiento', 'Placement'),
  'companion.comps.carriers': t6('Items je Träger', 'Items per carrier', '유닛별 아이템', '各弈子装备', 'Objetos por portador', 'Objets par porteur'),
  'companion.comps.endLevel': t6('Endstufe', 'Final level', '최종 레벨', '最终等级', 'Nivel final', 'Niveau final'),
  'companion.comps.share': t6('Anteil', 'Share', '비율', '占比', 'Proporción', 'Part'),
  'companion.comps.reach': t6('Stufe erreicht', 'Level reached', '레벨 도달', '到达等级', 'Nivel alcanzado', 'Niveau atteint'),
  'companion.comps.matchups': t6('Matchups', 'Matchups', '상성', '对位', 'Enfrentamientos', 'Matchups'),
  'companion.comps.strongVs': t6('Stark gegen', 'Strong against', '강한 상대', '克制', 'Fuerte contra', 'Fort contre'),
  'companion.comps.weakVs': t6('Schwach gegen', 'Weak against', '약한 상대', '被克制', 'Débil contra', 'Faible contre'),
  'companion.comps.ahead': t6('{n} % vorn', '{n}% ahead', '{n}% 우위', '{n}% 领先', '{n} % por delante', '{n} % devant'),

  'companion.units.search': t6('Unit suchen', 'Search unit', '유닛 검색', '搜索弈子', 'Buscar unidad', 'Chercher une unité'),
  'companion.units.unit': t6('Unit', 'Unit', '유닛', '弈子', 'Unidad', 'Unité'),
  'companion.units.bestItems': t6('Beste Items', 'Best items', '추천 아이템', '最佳装备', 'Mejores objetos', 'Meilleurs objets'),
  'companion.units.itemSets': t6('Beste Item-Kombinationen', 'Best item sets', '추천 아이템 조합', '最佳装备组合', 'Mejores combinaciones', 'Meilleures combinaisons'),
  'companion.units.inComps': t6('In Comps', 'In comps', '포함된 조합', '所在阵容', 'En composiciones', 'Dans les compos'),

  'companion.items.search': t6('Item suchen', 'Search item', '아이템 검색', '搜索装备', 'Buscar objeto', 'Chercher un objet'),
  'companion.items.finished': t6('Fertige Items', 'Completed items', '완성 아이템', '成装', 'Objetos completos', 'Objets complets'),
  'companion.items.emblem': t6('Embleme', 'Emblems', '상징', '纹章', 'Emblemas', 'Emblèmes'),
  'companion.items.special': t6('Besondere', 'Special', '특수', '特殊', 'Especiales', 'Spéciaux'),
  'companion.items.recipe': t6('Rezept', 'Recipe', '조합법', '合成', 'Receta', 'Recette'),
  'companion.items.bestUsers': t6('Beste Träger', 'Best carriers', '추천 유닛', '最佳携带者', 'Mejores portadores', 'Meilleurs porteurs'),

  'companion.early.boards': t6('Häufigste Boards', 'Most played boards', '가장 많이 쓰인 보드', '最常用站位', 'Tableros más jugados', 'Plateaux les plus joués'),

  'companion.history.more': t6('Weitere Spiele', 'More games', '더 보기', '更多对局', 'Más partidas', 'Plus de parties'),
  'companion.history.lobby': t6('Lobby', 'Lobby', '로비', '房间', 'Sala', 'Lobby'),
  'companion.history.myBoard': t6('Deine Aufstellung', 'Your board', '내 배치', '你的站位', 'Tu tablero', 'Votre plateau'),
  'companion.history.round': t6('Runde', 'Round', '라운드', '回合', 'Ronda', 'Manche'),

  'companion.common.retry': t6('Erneut laden', 'Reload', '다시 불러오기', '重新加载', 'Recargar', 'Recharger'),
  'companion.common.offline': t6('Keine Verbindung zu metastats.gg', 'No connection to metastats.gg', 'metastats.gg에 연결할 수 없음', '无法连接 metastats.gg', 'Sin conexión con metastats.gg', 'Pas de connexion à metastats.gg'),
  // Ab Companion 0.8
  'companion.tab.ingame': t6('Im Spiel', 'In game', '게임 중', '对局中', 'En partida', 'En partie'),
  'companion.settings.mode': t6('Anzeige im Spiel', 'In-game display', '게임 중 표시', '游戏内显示', 'Vista en partida', 'Affichage en jeu'),
  'companion.settings.modeAuto': t6('Automatisch', 'Automatic', '자동', '自动', 'Automático', 'Automatique'),
  'companion.settings.modeOverlay': t6('Overlay', 'Overlay', '오버레이', '浮窗', 'Superposición', 'Superposition'),
  'companion.settings.modeDesktop': t6('Desktop-Fenster', 'Desktop window', '데스크톱 창', '桌面窗口', 'Ventana de escritorio', 'Fenêtre de bureau'),
  'companion.settings.startWithClient': t6('Mit dem League-Client öffnen', 'Open with the League client', 'League 클라이언트와 함께 열기', '随 League 客户端打开', 'Abrir con el cliente de League', 'Ouvrir avec le client League'),
  'companion.settings.popupOnEnd': t6('Nach dem Spiel öffnen', 'Open after the game', '게임 후 열기', '对局结束后打开', 'Abrir tras la partida', 'Ouvrir après la partie'),
  'companion.settings.autoMove': t6('Auf den zweiten Bildschirm legen', 'Move to the second screen', '두 번째 화면으로 이동', '移到第二块屏幕', 'Mover a la segunda pantalla', 'Déplacer sur le second écran'),
  'companion.settings.compPicker': t6('Comp-Auswahl im Spiel', 'In-game comp picker', '게임 내 조합 선택', '游戏内阵容选择', 'Selector de composición en partida', 'Choix de compo en jeu'),
  'companion.settings.items': t6('Hilfe bei der Item-Auswahl', 'Item choice help', '아이템 선택 도움', '装备选择帮助', 'Ayuda al elegir objetos', "Aide au choix d'objets"),
  'companion.settings.scout': t6('Mitspieler zu Spielbeginn', 'Lobby players at game start', '게임 시작 시 로비 플레이어', '开局时的房间玩家', 'Jugadores de la sala al inicio', 'Joueurs du lobby en début de partie'),
  'companion.track.now': t6('dran', 'now', '현재', '当前', 'ahora', 'maintenant'),
  'companion.track.ago': t6('vor {n}', '{n} ago', '{n}라운드 전', '{n}轮前', 'hace {n}', 'il y a {n}'),
  'companion.track.never': t6('noch nicht', 'not yet', '아직', '尚未', 'aún no', 'pas encore'),
  'companion.track.unlikely': t6('als nächster Gegner unwahrscheinlich', 'unlikely as next opponent', '다음 상대일 가능성 낮음', '不太可能是下一个对手', 'poco probable como próximo rival', 'peu probable comme prochain adversaire'),
  'companion.picker.search': t6('Unit, Trait oder Comp', 'Unit, trait or comp', '유닛, 시너지 또는 조합', '弈子、羁绊或阵容', 'Unidad, rasgo o composición', 'Unité, trait ou compo'),
  'companion.picker.onBoard': t6('{n} auf dem Brett', '{n} on board', '보드에 {n}', '场上{n}个', '{n} en el tablero', '{n} sur le plateau'),
  'companion.picker.switch': t6('Comp wechseln', 'Switch comp', '조합 변경', '更换阵容', 'Cambiar composición', 'Changer de compo'),
  'companion.items.for': t6('für {item}', 'for {item}', '{item}용', '用于{item}', 'para {item}', 'pour {item}'),
  'companion.items.best': t6('beste Wahl', 'best pick', '최선', '最佳', 'mejor opción', 'meilleur choix'),
  'companion.items.trait': t6('Trait deiner Comp', 'Your comp trait', '내 조합 시너지', '你的阵容羁绊', 'Rasgo de tu composición', 'Trait de ta compo'),
  'companion.live.recent': t6('Letzte Spiele', 'Recent games', '최근 게임', '最近对局', 'Partidas recientes', 'Parties récentes'),
  'companion.live.avg': t6('Ø-Platz', 'Avg. place', '평균 등수', '平均名次', 'Puesto medio', 'Place moy.'),
  // Ab 0.11: Werbung im Hauptfenster und Abo „Werbefrei“ (Karte in den Einstellungen). {price} = Preis mit Währung.
  'companion.ads.title': t6('Werbefrei', 'Ad-free', '광고 없음', '无广告', 'Sin anuncios', 'Sans publicité'),
  'companion.ads.perMonth': t6('{price} im Monat', '{price} per month', '월 {price}', '每月 {price}', '{price} al mes', '{price} par mois'),
  'companion.ads.perYear': t6('{price} im Jahr', '{price} per year', '연 {price}', '每年 {price}', '{price} al año', '{price} par an'),
  'companion.ads.signIn': t6('Mit Overwolf anmelden', 'Sign in with Overwolf', 'Overwolf로 로그인', '使用 Overwolf 登录', 'Iniciar sesión con Overwolf', 'Se connecter avec Overwolf'),
  'companion.ads.active': t6('Aktiv', 'Active', '사용 중', '已生效', 'Activo', 'Actif'),
  'companion.ads.manage': t6('Abo verwalten', 'Manage subscription', '구독 관리', '管理订阅', 'Gestionar suscripción', 'Gérer l’abonnement'),
  'companion.ads.unavailable': t6('Status nicht abrufbar', 'Status unavailable', '상태를 불러올 수 없음', '无法获取状态', 'Estado no disponible', 'Statut indisponible'),
  'companion.ads.check': t6('Status prüfen', 'Check status', '상태 확인', '检查状态', 'Comprobar estado', 'Vérifier le statut'),
  'companion.ads.remove': t6('Werbung entfernen', 'Remove ads', '광고 제거', '去除广告', 'Quitar anuncios', 'Retirer la publicité'),
  'companion.ingame.player': t6('Spieler', 'Player', '플레이어', '玩家', 'Jugador', 'Joueur'),
  'companion.ingame.hp': t6('Leben', 'HP', '체력', '血量', 'Vida', 'PV'),
  'companion.ingame.fought': t6('Zuletzt gegen', 'Last fought', '마지막 대전', '上次交手', 'Último duelo', 'Dernier duel'),
  'companion.ingame.rank': t6('Rang', 'Rank', '랭크', '段位', 'Rango', 'Rang'),
  'companion.history.hits': t6('Spieler mit diesem Namen', 'Players with this name', '같은 이름의 플레이어', '同名玩家', 'Jugadores con este nombre', 'Joueurs avec ce nom'),
  'companion.tier.iron': t6('Iron', 'Iron', '아이언', '黑铁', 'Hierro', 'Fer'),
  'companion.tier.bronze': t6('Bronze', 'Bronze', '브론즈', '青铜', 'Bronce', 'Bronze'),
  'companion.tier.silver': t6('Silver', 'Silver', '실버', '白银', 'Plata', 'Argent'),
  'companion.tier.gold': t6('Gold', 'Gold', '골드', '黄金', 'Oro', 'Or'),
  'companion.tier.platinum': t6('Platinum', 'Platinum', '플래티넘', '白金', 'Platino', 'Platine'),
  'companion.tier.emerald': t6('Emerald', 'Emerald', '에메랄드', '翡翠', 'Esmeralda', 'Émeraude'),
  'companion.tier.diamond': t6('Diamond', 'Diamond', '다이아몬드', '钻石', 'Diamante', 'Diamant'),
  'companion.tier.master': t6('Master', 'Master', '마스터', '大师', 'Maestro', 'Maître'),
  'companion.tier.grandmaster': t6('Grandmaster', 'Grandmaster', '그랜드마스터', '宗师', 'Gran Maestro', 'Grand Maître'),
  'companion.tier.challenger': t6('Challenger', 'Challenger', '챌린저', '最强王者', 'Aspirante', 'Challenger'),
  // Ab 0.9: Filterleiste der Comp-Liste (Wortlaut wie die Seite, i18n-dict.ts tft.filter.* / tft.cost.* / tft.adv.*).
  'companion.filter.patch': t6('Patch', 'Patch', '패치', '版本', 'Parche', 'Patch'),
  'companion.filter.current': t6('Aktueller Patch', 'Current patch', '현재 패치', '当前版本', 'Parche actual', 'Patch actuel'),
  'companion.filter.previous': t6('Voriger Patch', 'Previous patch', '이전 패치', '上个版本', 'Parche anterior', 'Patch précédent'),
  'companion.filter.rank': t6('Rang', 'Rank', '랭크', '段位', 'Rango', 'Rang'),
  'companion.filter.days': t6('Zeitfenster', 'Time window', '기간', '时间范围', 'Periodo', 'Période'),
  'companion.filter.dayOne': t6('Letzter Tag', 'Last day', '최근 1일', '最近1天', 'Último día', 'Dernier jour'),
  'companion.filter.dayN': t6('Letzte {n} Tage', 'Last {n} days', '최근 {n}일', '最近{n}天', 'Últimos {n} días', '{n} derniers jours'),
  'companion.filter.region': t6('Region', 'Region', '지역', '区域', 'Región', 'Région'),
  'companion.filter.allRegions': t6('Alle Regionen', 'All regions', '모든 지역', '所有区域', 'Todas las regiones', 'Toutes les régions'),
  'companion.filter.sort': t6('Sortieren nach', 'Sort by', '정렬 기준', '排序方式', 'Ordenar por', 'Trier par'),
  'companion.comps.pick': t6('Pickrate', 'Pick rate', '픽률', '选取率', 'Tasa de elección', 'Taux de pick'),
  'companion.bucket.all': t6('Alle Ränge', 'All ranks', '모든 랭크', '所有段位', 'Todos los rangos', 'Tous les rangs'),
  'companion.bucket.challenger': t6('Challenger', 'Challenger', '챌린저', '王者', 'Aspirante', 'Challenger'),
  'companion.bucket.grandmaster_plus': t6('Grandmaster+', 'Grandmaster+', '그랜드마스터+', '宗师+', 'Grand Maestro+', 'Grand Maître+'),
  'companion.bucket.master_plus': t6('Master+', 'Master+', '마스터+', '大师+', 'Maestro+', 'Maître+'),
  'companion.bucket.diamond_plus': t6('Diamant+', 'Diamond+', '다이아+', '钻石+', 'Diamante+', 'Diamant+'),
  'companion.bucket.emerald_plus': t6('Smaragd+', 'Emerald+', '에메랄드+', '翡翠+', 'Esmeralda+', 'Émeraude+'),
  'companion.bucket.platinum_plus': t6('Platin+', 'Platinum+', '플래티넘+', '铂金+', 'Platino+', 'Platine+'),
  'companion.bucket.gold': t6('Gold', 'Gold', '골드', '黄金', 'Oro', 'Or'),
  'companion.bucket.silver': t6('Silber', 'Silver', '실버', '白银', 'Plata', 'Argent'),
  'companion.bucket.bronze': t6('Bronze', 'Bronze', '브론즈', '青铜', 'Bronce', 'Bronze'),
  'companion.cost.all': t6('Alle', 'All', '전체', '全部', 'Todos', 'Tous'),
  'companion.cost.reroll': t6('Reroll (1-2)', 'Reroll (1-2)', '리롤 (1-2)', 'Reroll (1-2)', 'Reroll (1-2)', 'Reroll (1-2)'),
  'companion.cost.mid': t6('Mid (3)', 'Mid (3)', '중간 (3)', '中费 (3)', 'Mid (3)', 'Mid (3)'),
  'companion.cost.fast8': t6('Fast 8/9 (4-5)', 'Fast 8/9 (4-5)', 'Fast 8/9 (4-5)', 'Fast 8/9 (4-5)', 'Fast 8/9 (4-5)', 'Fast 8/9 (4-5)'),
  'companion.adv.title': t6('Erweiterte Filter', 'Advanced filters', '고급 필터', '高级筛选', 'Filtros avanzados', 'Filtres avancés'),
  'companion.adv.reset': t6('Zurücksetzen', 'Reset', '초기화', '重置', 'Restablecer', 'Réinitialiser'),
  'companion.adv.avgMax': t6('Ø max', 'Avg max', '평균 최대', '平均最大', 'Med. máx', 'Moy. max'),
  'companion.adv.top4Min': t6('Top 4 min', 'Top 4 min', 'Top 4 최소', 'Top 4 最小', 'Top 4 mín', 'Top 4 min'),
  'companion.adv.top1Min': t6('Top 1 min', 'Top 1 min', 'Top 1 최소', 'Top 1 最小', 'Top 1 mín', 'Top 1 min'),
  'companion.adv.pickMax': t6('Pick max', 'Pick max', '픽률 최대', '选取率最大', 'Pick máx', 'Pick max'),
  'companion.adv.gamesMin': t6('Spiele min', 'Games min', '경기 최소', '场次最小', 'Partidas mín', 'Parties min'),
  'companion.adv.preset.gems': t6('Hidden Gems', 'Hidden Gems', '숨은 보석', '隐藏宝藏', 'Joyas Ocultas', 'Pépites cachées'),
  'companion.adv.preset.safe': t6('Safe Picks', 'Safe Picks', '안전 픽', '稳健选择', 'Picks Seguros', 'Picks sûrs'),
  // Ab 0.9: Feinregler der Gegner-Markierung auf Riots Spielerliste.
  'companion.settings.nudge': t6('Gegner-Markierung ausrichten', 'Align opponent marking', '상대 표시 위치 조정', '调整对手标记位置', 'Ajustar marca de rivales', 'Ajuster le marquage des adversaires'),
  'companion.settings.nudgeX': t6('Waagrecht', 'Horizontal', '가로', '水平', 'Horizontal', 'Horizontal'),
  'companion.settings.nudgeY': t6('Senkrecht', 'Vertical', '세로', '垂直', 'Vertical', 'Vertical'),
  'companion.settings.nudgeScale': t6('Größe', 'Size', '크기', '大小', 'Tamaño', 'Taille'),

  // Ab 0.10: Reiter der Website. Wortlaut wie die Seite (Schluessel in i18n-dict.ts in Klammern).
  'companion.tab.unlocks': t6('Unlocks', 'Unlocks', '해금', '解锁', 'Desbloqueos', 'Déblocages'), // nav.unlocks
  'companion.tab.tables': t6('Tabellen', 'Tables', '표', '表格', 'Tablas', 'Tableaux'), // nav.tables
  'companion.tab.build': t6('What to build', 'What to build', '무엇을 만들까', '出什么装备', 'Qué construir', 'Que construire'), // tft.build.title
  'companion.comps.overview': t6('Übersicht', 'Overview', '개요', '总览', 'Resumen', 'Aperçu'), // tft.comps.tab.overview
  'companion.comps.list': t6('Liste', 'List', '목록', '列表', 'Lista', 'Liste'), // tft.comps.tab.list
  'companion.comps.byCost': t6('Kosten', 'Cost', '코스트', '费用', 'Coste', 'Coût'), // tft.comps.atlas.groupCost
  'companion.comps.byTier': t6('Tier', 'Tier', '티어', '梯队', 'Tier', 'Tier'), // tft.comps.atlas.groupTier
  'companion.comps.costN': t6('{n} Kosten', '{n} Cost', '{n}코스트', '{n}费', 'Coste {n}', 'Coût {n}'), // tft.comps.atlas.cost
  'companion.comps.fast9': t6('Fast 9', 'Fast 9', '빠른 9레벨', '速9', 'Nivel 9 rápido', 'Niveau 9 rapide'),
  'companion.comps.fast8': t6('Fast 8', 'Fast 8', '빠른 8레벨', '速8', 'Nivel 8 rápido', 'Niveau 8 rapide'),
  'companion.comps.reroll': t6('Reroll', 'Reroll', '리롤', '赌狗', 'Reroll', 'Reroll'),
  'companion.sort.trending': t6('Trending', 'Trending', '트렌딩', '趋势', 'Tendencia', 'Tendance'), // tft.velocity.trending
  'companion.delta.new': t6('NEU', 'NEW', '신규', '新', 'NUEVO', 'NOUV.'), // tft.velocity.newComp
  'companion.delta.vs': t6('Δ vs {p}', 'Δ vs {p}', '{p} 대비 Δ', 'Δ 对比 {p}', 'Δ vs {p}', 'Δ vs {p}'), // tft.delta.vsPatch
  'companion.delta.title': t6('Δ Platz', 'Δ place', 'Δ 순위', 'Δ 名次', 'Δ posición', 'Δ place'), // tft.explorer.x.delta
  'companion.common.showMore': t6('+ {n} weitere anzeigen', '+ {n} more', '+ {n} 개 더 보기', '+ 还有 {n} 项', '+ {n} más', '+ {n} de plus'), // tft.player.showMore
  'companion.common.showLess': t6('Weniger anzeigen', 'Show less', '간단히 보기', '收起', 'Mostrar menos', 'Voir moins'), // tft.player.showLess
  'companion.col.champion': t6('Champion', 'Champion', '챔피언', '英雄', 'Campeón', 'Champion'), // tft.champion
  'companion.units.cost': t6('{n}-Cost', '{n}-Cost', '{n}코스트', '{n}费', 'Coste {n}', 'Coût {n}'), // tft.build.costGroup
  'companion.units.allTraits': t6('Alle Traits', 'All traits', '모든 특성', '所有羁绊', 'Todos los rasgos', 'Toutes les origines'), // tft.unit.trait.allTraits
  'companion.units.trait': t6('Trait', 'Trait', '특성', '羁绊', 'Rasgo', 'Origine'),
  'companion.unit.ability': t6('Fähigkeit', 'Ability', '스킬', '技能', 'Habilidad', 'Compétence'), // tft.unit.ability
  'companion.unit.stats': t6('Werte', 'Stats', '능력치', '属性', 'Estadísticas', 'Statistiques'), // tft.unit.stats
  'companion.unit.unlock': t6('Freischaltung', 'Unlock', '해금 조건', '解锁条件', 'Desbloqueo', 'Déblocage'), // tft.unlocks.unlock
  'companion.unit.levelN': t6('Stufe {n}+', 'Level {n}+', '레벨 {n}+', '{n}级+', 'Nivel {n}+', 'Niveau {n}+'), // tft.unlocks.level
  'companion.unit.starDist': t6('Sterne', 'Star levels', '성급', '星级', 'Estrellas', 'Étoiles'), // tft.unit.starDist
  'companion.unit.slots': t6('Item-Plätze', 'Item slots', '아이템 슬롯', '装备栏位', 'Slots de objetos', 'Emplacements d’objets'), // tft.itemSlotOrder
  'companion.unit.slot1': t6('Erster Slot', 'First slot', '첫 번째 슬롯', '第一件装备', 'Primer slot', 'Premier slot'), // tft.slotFirst
  'companion.unit.slot2': t6('Zweiter Slot', 'Second slot', '두 번째 슬롯', '第二件装备', 'Segundo slot', 'Deuxième slot'), // tft.slotSecond
  'companion.unit.slot3': t6('Dritter Slot', 'Third slot', '세 번째 슬롯', '第三件装备', 'Tercer slot', 'Troisième slot'), // tft.slotThird
  'companion.unit.timeline': t6('Patch-Verlauf', 'Patch timeline', '패치 추이', '版本走势', 'Cronología de parches', 'Évolution par patch'), // tft.unitTimeline
  'companion.unit.placeChange': t6('Platz-Änderung', 'Place Change', '순위 변화', '名次变化', 'Cambio de puesto', 'Écart de place'), // tft.unit.placeChange
  'companion.unit.playRate': t6('Spielrate', 'Play Rate', '사용률', '使用率', 'Tasa de uso', 'Taux d’utilisation'), // tft.unit.playRate
  'companion.unit.tabBuilds': t6('Builds', 'Builds', '빌드', '出装', 'Builds', 'Builds'), // tft.explorer.x.tab.builds
  'companion.unit.tabItems': t6('Items', 'Items', '아이템', '装备', 'Ítems', 'Objets'), // tft.explorer.x.tab.items
  'companion.unit.stars': t6('Sterne', 'Stars', '별', '星级', 'Estrellas', 'Étoiles'), // tft.stars
  'companion.unit.starAll': t6('Alle', 'All', '전체', '全部', 'Todos', 'Tous'), // tft.starTierAll
  'companion.unit.itemsShort': t6('Items', 'Items', '아이템', '装备', 'Ítems', 'Objets'), // tft.itemsShort
  'companion.unit.itemKind': t6('Itemsorte', 'Item type', '아이템 종류', '装备类型', 'Tipo de ítem', 'Type d\'objet'), // tft.explorer.x.itemKind
  'companion.unit.openExplorer': t6('Im Explorer öffnen', 'Open in Explorer', '탐색기에서 열기', '在浏览器中打开', 'Abrir en Explorador', 'Ouvrir dans l\'Explorateur'), // tft.drill.openInExplorer
  'companion.unit.build': t6('Build', 'Build', '빌드', '出装', 'Build', 'Build'), // tft.unit.build
  'companion.unit.item': t6('Item', 'Item', '아이템', '装备', 'Objeto', 'Objet'), // tft.unit.item
  'companion.unit.tier': t6('Stufe', 'Tier', '티어', '等级', 'Tier', 'Tier'), // tft.unit.tier
  'companion.unit.frequency': t6('Häufigkeit', 'Frequency', '빈도', '频率', 'Frecuencia', 'Fréquence'), // tft.unit.frequency
  'companion.unit.allBoards': t6('Alle {unit}', 'All {unit}', '모든 {unit}', '全部 {unit}', 'Todos los {unit}', 'Tous les {unit}'), // tft.unit.allBoards
  'companion.unit.recommended': t6('Empfohlene Builds', 'Recommended Builds', '추천 빌드', '推荐出装', 'Builds recomendadas', 'Builds recommandés'), // tft.unit.recommendedBuilds
  'companion.unit.topItems': t6('Top-Items', 'Top Items', '추천 아이템', '推荐装备', 'Mejores objetos', 'Meilleurs objets'), // tft.unit.topItems
  'companion.unit.topArtifacts': t6('Meistgespielte Artefakte', 'Most played Artifacts', '많이 쓰인 아티팩트', '最常用神器', 'Artefactos más usados', 'Artefacts les plus joués'), // tft.unit.topArtifacts
  'companion.unit.topEmblems': t6('Meistgespielte Embleme', 'Most played Emblems', '많이 쓰인 문장', '最常用徽章', 'Emblemas más usados', 'Emblèmes les plus joués'), // tft.unit.topEmblems
  'companion.unit.compsWith': t6('Comps mit dieser Unit', 'Comps with this unit', '이 유닛을 사용하는 조합', '使用该英雄的阵容', 'Comps con esta unidad', 'Comps avec cette unité'), // tft.compsWithUnit
  'companion.unl.condition': t6('Bedingung', 'Condition', '조건', '条件', 'Condición', 'Condition'), // tft.unlocks.condition
  'companion.items.tierList': t6('Tier-Liste', 'Tier list', '티어 리스트', '梯队榜', 'Tier list', 'Tier list'),
  'companion.items.kind.standard': t6('Craftables', 'Craftables', '조합 아이템', '合成装备', 'Fabricables', 'Fabricables'), // tft.item.kind.items
  'companion.items.kind.radiant': t6('Radiants', 'Radiants', '래디언트', '光明版', 'Radiantes', 'Radieux'), // tft.item.kind.radiants
  'companion.items.kind.artifact': t6('Artefakte', 'Artifacts', '아티팩트', '神器', 'Artefactos', 'Artefacts'), // tft.item.bucket.artifact
  'companion.items.kind.emblem': t6('Embleme', 'Emblems', '문장', '徽章', 'Emblemas', 'Emblèmes'), // tft.item.bucket.emblem
  'companion.items.kind.potion': t6('Tränke', 'Potions', '물약', '药水', 'Pociones', 'Potions'), // tft.item.kind.potions
  'companion.items.countN': t6('{n} Items', '{n} items', '아이템 {n}개', '{n}件装备', '{n} objetos', '{n} objets'), // tft.item.count
  'companion.items.countOne': t6('1 Item', '1 item', '아이템 1개', '1件装备', '1 objeto', '1 objet'), // tft.item.countOne
  'companion.items.bestHolders': t6('Beste Träger', 'Best item holders', '최고의 사용 챔피언', '最佳装备英雄', 'Mejores portadores', 'Meilleurs porteurs'), // tft.item.bestHolders
  'companion.items.commonHolders': t6('Häufigste Träger', 'Most common holders', '가장 많이 사용하는 챔피언', '最常装备的英雄', 'Portadores más comunes', 'Porteurs les plus fréquents'), // tft.topUsers
  'companion.items.holdersDelta': t6('Delta', 'Delta', '델타', '差值', 'Delta', 'Delta'), // tft.item.sortDelta
  'companion.items.placeDist': t6('Platzverteilung', 'Placement distribution', '순위 분포', '名次分布', 'Distribución de posiciones', 'Répartition des places'), // tft.explorer.x.placeDist
  'companion.items.place1': t6('Platz 1', '1st', '1위', '第1名', 'Puesto 1', '1re place'), // tft.item.place1
  'companion.items.place24': t6('Platz 2–4', '2nd–4th', '2–4위', '第2–4名', 'Puesto 2–4', 'Places 2–4'), // tft.item.place24
  'companion.items.place58': t6('Platz 5–8', '5th–8th', '5–8위', '第5–8名', 'Puesto 5–8', 'Places 5–8'), // tft.item.place58
  'companion.tables.title': t6('Loot-Tabellen', 'Loot Tables', '전리품 표', '战利品表', 'Tablas de botín', 'Tables de butin'), // tft.tables.title
  // What to build (BuildBoxCard / WhatToBuildView)
  'companion.build.placeholder': t6('Unit und Items', 'Unit and items', '유닛과 아이템', '单位和装备', 'Unidad e ítems', 'Unité et objets'), // tft.build.placeholder
  'companion.build.addUnit': t6('Unit hinzufügen', 'Add unit', '유닛 추가', '添加单位', 'Añadir unidad', 'Ajouter une unité'), // tft.build.addUnit
  'companion.build.costGroup': t6('{n}-Cost', '{n}-Cost', '{n}코스트', '{n}费', 'Coste {n}', 'Coût {n}'), // tft.build.costGroup
  'companion.build.apply': t6('Übernehmen', 'Apply', '적용', '应用', 'Aplicar', 'Appliquer'), // tft.explorer.x.apply
  'companion.build.notFound': t6('Nicht gefunden', 'Not found', '찾을 수 없음', '未找到', 'No encontrado', 'Introuvable'), // tft.explorer.x.notFound
  'companion.build.or': t6('oder', 'or', '또는', '或', 'o', 'ou'), // tft.explorer.x.or
  'companion.build.remove': t6('Entfernen', 'Remove', '제거', '移除', 'Quitar', 'Retirer'), // tft.explorer.x.remove
  'companion.build.starLevel': t6('Sterne', 'Star level', '성급', '星级', 'Nivel de estrella', 'Niveau d\'étoile'), // tft.explorer.starLevel
  'companion.build.allStars': t6('Alle', 'All', '전체', '全部', 'Todas', 'Toutes'), // tft.build.allStars
  'companion.build.allTraits': t6('Alle Synergien', 'All traits', '모든 시너지', '所有羁绊', 'Todas las sinergias', 'Toutes les synergies'), // tft.build.allTraits
  'companion.build.single': t6('Einzel', 'Single', '단일', '单件', 'Individual', 'Seul'), // tft.build.single
  'companion.build.duo': t6('Duo', 'Duo', '듀오', '双件', 'Dúo', 'Duo'), // tft.build.duo
  'companion.build.trio': t6('Trio', 'Trio', '트리오', '三件', 'Trío', 'Trio'), // tft.build.trio
  'companion.build.kind.standard': t6('Items', 'Items', '아이템', '装备', 'Ítems', 'Objets'), // tft.explorer.items
  'companion.build.kind.artifact': t6('Artefakte', 'Artifacts', '아티팩트', '神器', 'Artefactos', 'Artefacts'), // tft.item.bucket.artifact
  'companion.build.kind.emblem': t6('Embleme', 'Emblems', '문장', '徽章', 'Emblemas', 'Emblèmes'), // tft.item.bucket.emblem
  'companion.build.kind.radiant': t6('Radiant', 'Radiant', '래디언트', '光明版', 'Radiantes', 'Radieux'), // tft.item.bucket.radiant
  'companion.build.avgPlace': t6('Ø Platz', 'Avg place', '평균 순위', '平均名次', 'Posición media', 'Place moy.'), // tft.explorer.sort.avg
  'companion.build.fix': t6('Festsetzen', 'Lock in', '고정', '固定', 'Fijar', 'Fixer'), // tft.build.fix
  'companion.build.compare': t6('Vergleichen', 'Compare', '비교', '比较', 'Comparar', 'Comparer'), // tft.build.compare
  'companion.build.tie': t6('Kein klarer Unterschied', 'No clear difference', '뚜렷한 차이 없음', '无明显差异', 'Sin diferencia clara', 'Pas de différence nette'), // tft.build.tie
  'companion.build.few': t6('Zu wenig Spiele', 'Too few games', '경기 수 부족', '场次不足', 'Muy pocas partidas', 'Trop peu de parties'), // tft.build.few
  'companion.build.better': t6('{a} vor {b} · {d} Plätze', '{a} over {b} · {d} places', '{a} > {b} · {d}순위', '{a} 优于 {b} · {d} 名', '{a} antes que {b} · {d} puestos', '{a} devant {b} · {d} places'), // tft.build.better
  'companion.build.err.busy': t6('Server ausgelastet', 'Server busy', '서버 사용량 많음', '服务器繁忙', 'Servidor ocupado', 'Serveur occupé'), // tft.explorer.x.err.busy
  'companion.build.err.timeout': t6('Abfrage zu aufwendig', 'Query too heavy', '쿼리가 너무 무거움', '查询过于复杂', 'Consulta demasiado pesada', 'Requête trop lourde'), // tft.explorer.x.err.timeout
  'companion.build.err.notReady': t6('Diese Ansicht ist ab dem nächsten Datenstand verfügbar', 'This view becomes available with the next data update', '이 보기는 다음 데이터 업데이트부터 이용할 수 있습니다', '此视图将在下次数据更新后可用', 'Esta vista estará disponible con la próxima actualización de datos', 'Cette vue sera disponible à la prochaine mise à jour des données'), // tft.explorer.x.err.notReady
  'companion.build.err.unavailable': t6('Explorer gerade nicht erreichbar', 'Explorer currently unavailable', '탐색기를 현재 사용할 수 없음', '探索器暂时不可用', 'Explorador no disponible ahora', 'Explorateur indisponible pour le moment'), // tft.explorer.x.err.unavailable
  'companion.build.retry': t6('Erneut versuchen', 'Try again', '다시 시도', '重试', 'Reintentar', 'Réessayer'), // tft.explorer.x.retry
  // Eigener Text (die Seite bietet unter Smaragd keinen Rang an): Rang des gemeinsamen Filters zu niedrig.
} as const;

export type CompanionTranslationKey = keyof typeof COMPANION_TRANSLATIONS;
