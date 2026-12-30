/* Brojanje preuzimanja liste: šalje samo jezik (sr/no). Bez kolačića i bez localStorage; link radi i kad brojanje ne radi. */
(function(){document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[data-lista]');if(!a)return;var j=a.getAttribute('data-lista'),ok=false;try{ok=navigator.sendBeacon&&navigator.sendBeacon('/api/preuzimanje',j)}catch(x){}if(!ok){try{fetch('/api/preuzimanje',{method:'POST',body:j,keepalive:true})}catch(x){}}})})();
(function(){var t=document.querySelector('.toc');if(!t)return;if(window.innerWidth<1260)t.removeAttribute('open');var L=[].slice.call(t.querySelectorAll('a'));if(!('IntersectionObserver' in window))return;var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){L.forEach(function(a){a.classList.toggle('on',a.getAttribute('href')==='#'+e.target.id)})}})},{rootMargin:'-20% 0px -70% 0px'});L.forEach(function(a){var h=document.getElementById(a.getAttribute('href').slice(1));if(h)io.observe(h)});})();
(function(){var n=document.getElementById('glavni-meni');if(!n||n.querySelector('.nav-toggle'))return;var b=document.createElement('button');b.type='button';b.className='nav-toggle';b.setAttribute('aria-expanded','false');b.setAttribute('aria-controls','glavni-meni');b.innerHTML='<span class="nav-bars" aria-hidden="true"></span><span>'+(document.documentElement.lang==='nb'?'Meny':'Meni')+'</span>';n.insertBefore(b,n.firstChild);b.addEventListener('click',function(){var o=n.classList.toggle('open');b.setAttribute('aria-expanded',o?'true':'false');});})();
// ═══════════════════════════════════════════════════
    //  KONTAKT — sende melding på e-post
    //
    //
    //  Fungerer automatisk når siden er hostet på Netlify.
    //  Hvis du bruker en annen hosting, opprett en konto på
    //  formspree.io og skriv inn skjema-ID-en her:
    const FORMSPREE_ID = '';   // f.eks. 'xzbqwrgk'
    // ═══════════════════════════════════════════════════
    (function(){
      const f = document.getElementById('kontakt-forma');
      if (!f) return;
      const status = document.getElementById('k-status');
      const dugme  = document.getElementById('k-dugme');
      const tekst  = dugme.querySelector('span');

      function poruka(tip, txt) {
        status.className = 'kontakt-status ' + tip;
        status.textContent = txt;
      }

      f.addEventListener('submit', async function(e){
        e.preventDefault();
        if (!f.reportValidity()) return;

        dugme.disabled = true;
        tekst.textContent = 'Sender…';
        poruka('', '');

        const podaci = new FormData(f);

        try {
          let odgovor;
          if (FORMSPREE_ID) {
            odgovor = await fetch('https://formspree.io/f/' + FORMSPREE_ID, {
              method: 'POST', body: podaci, headers: { 'Accept': 'application/json' }
            });
          } else {
            // Netlify Forms
            odgovor = await fetch('/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams(podaci).toString()
            });
          }

          if (odgovor.ok) {
            f.reset();
            poruka('ok', '✓ Meldingen er sendt. Takk — jeg svarer deg så snart som mulig.');
            tekst.textContent = 'Sendt';
            setTimeout(function(){
              dugme.disabled = false;
              tekst.textContent = 'Send melding';
            }, 3500);
          } else {
            throw new Error('status ' + odgovor.status);
          }
        } catch (err) {
          poruka('err', 'Sending mislyktes akkurat nå. Prøv igjen om et øyeblikk.');
          dugme.disabled = false;
          tekst.textContent = 'Send melding';
        }
      });
    })();

    // ── Interaktiv 72-regel ──
    (function(){
      const rng = document.getElementById('r72-rng');
      if (!rng) return;
      const rate = document.getElementById('r72-rate');
      const rTxt = document.getElementById('r72-r');
      const yrs  = document.getElementById('r72-years');
      function osvezi() {
        const r = parseFloat(rng.value);
        const g = 72 / r;
        rate.textContent = r.toString().replace('.', ',') + ' %';
        rTxt.textContent = r.toString().replace('.', ',');
        yrs.textContent  = g.toFixed(1).replace('.', ',');
      }
      rng.addEventListener('input', osvezi);
      osvezi();
    })();

    // ── Søk i artikler ──
    (function(){
      const inp = document.getElementById('pretraga');
      const brojEl = document.getElementById('pretraga-broj');
      if (!inp) return;
      const kartice = [...document.querySelectorAll('.article-card[data-search]')];
      const sekcije = [...document.querySelectorAll('.chapter-section')];
      const ukupno = kartice.length;
      function filtriraj() {
        const q = inp.value.trim().toLowerCase();
        if (!q) {
          kartice.forEach(k => k.classList.remove('hidden'));
          sekcije.forEach(s => s.classList.remove('hidden'));
          brojEl.textContent = '';
          return;
        }
        const reci = q.split(/\s+/);
        let pogodaka = 0;
        kartice.forEach(k => {
          const t = k.dataset.search;
          const ok = reci.every(r => t.includes(r));
          k.classList.toggle('hidden', !ok);
          if (ok) pogodaka++;
        });
        sekcije.forEach(s => {
          const vidljivih = s.querySelectorAll('.article-card:not(.hidden)').length;
          s.classList.toggle('hidden', vidljivih === 0);
        });
        brojEl.textContent = pogodaka === 0
          ? 'Ingen resultater for «' + inp.value.trim() + '»'
          : pogodaka + ' av ' + ukupno + ' artikler'
      }
      inp.addEventListener('input', filtriraj);
      inp.addEventListener('search', filtriraj);
    })();

    // ── Rotasjon av sitater ──
    const citati = [
      { tekst: '"Aksjemarkedet er en mekanisme for å overføre penger fra de utålmodige til de tålmodige."', autor: '— Warren Buffett' },
      { tekst: '"Pris er det du betaler. Verdi er det du får."', autor: '— Warren Buffett' },
      { tekst: '"Noen sitter i skyggen i dag fordi noen plantet et tre for lenge siden."', autor: '— Warren Buffett' },
      { tekst: '"Investorer har tapt langt mer penger ved å forberede seg på eller forsøke å forutsi korreksjoner, enn i selve korreksjonene."', autor: '— Peter Lynch, One Up on Wall Street (1989)' },
      { tekst: '"Store formuer bygges ikke ved å kjøpe og selge — men ved å vente."', autor: '— Charlie Munger' },
      { tekst: '"Alt jeg vet er at jeg ikke vet noe — men jeg vet det bedre enn de fleste."', autor: '— Charlie Munger' },
      { tekst: '"Aksjemarkedet er fullt av folk som kjenner prisen på alt, men verdien av ingenting."', autor: '— Philip A. Fisher, Common Stocks and Uncommon Profits (1958)' },
      { tekst: '"Investering er en bransje der du kan se veldig dum ut i lang tid — før det viser seg at du hadde rett."', autor: '— Bill Ackman' },
      { tekst: '"En investor som får panikk når markedet faller, er ikke en investor — han er en spekulant som ikke visste hva han gjorde."', autor: '— Benjamin Graham' },
      { tekst: '"Du kan ikke forutsi, men du kan være forberedt."', autor: '— Howard Marks' },
    ];
    let citatIdx = 0;
    const qText = document.getElementById('quote-text');
    const qCite = document.getElementById('quote-cite');
    if (qText && qCite) setInterval(() => {
      qText.style.opacity = '0'; qCite.style.opacity = '0';
      setTimeout(() => {
        citatIdx = (citatIdx + 1) % citati.length;
        qText.textContent = citati[citatIdx].tekst;
        qCite.textContent = citati[citatIdx].autor;
        qText.style.opacity = '1'; qCite.style.opacity = '1';
      }, 500);
    }, 6000);

    // ── Quiz ──
    function quizCheck(btn, result) {
      const group = btn.closest('.quiz-q').querySelectorAll('button');
      group.forEach(b => { b.disabled = true; b.style.opacity = '0.6'; });
      if (result === 'correct') {
        btn.style.background = '#1a3a2a';
        btn.style.borderColor = '#5fba7d';
        btn.style.color = '#5fba7d';
        btn.style.opacity = '1';
      } else {
        btn.style.background = '#3a1a1a';
        btn.style.borderColor = '#e06060';
        btn.style.color = '#e06060';
        btn.style.opacity = '1';
      }
    }

    // ── Scroll reveal ──
    const revealEls = document.querySelectorAll('.reveal');
    const observer = new IntersectionObserver(entries => {
      entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('visible'); });
    }, { threshold: 0.1 });
    revealEls.forEach(el => observer.observe(el));

    // ── Interaktiv analog klokke ──
    const clockWidget = document.getElementById('clock-widget');
    clockWidget.innerHTML = `
      <div class="clock-box">
        <p class="clock-label">Norsk tid (CET)</p>
        <div class="clock-face">
          <svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
            <!-- Bakgrunn -->
            <circle cx="60" cy="60" r="58" fill="#1a2235" stroke="#b8973a" stroke-width="1.5"/>
            <!-- Timemarkører -->
            ${Array.from({length:12},(_,i)=>{
              const a=(i*30-90)*Math.PI/180;
              const r1=50, r2=54;
              const x1=60+r1*Math.cos(a), y1=60+r1*Math.sin(a);
              const x2=60+r2*Math.cos(a), y2=60+r2*Math.sin(a);
              return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#b8973a" stroke-width="${i%3===0?2:1}"/>`;
            }).join('')}
            <!-- Visere -->
            <line id="hr-hand"  x1="60" y1="60" x2="60" y2="30" stroke="#f5f0e8" stroke-width="3"  stroke-linecap="round"/>
            <line id="min-hand" x1="60" y1="60" x2="60" y2="22" stroke="#f5f0e8" stroke-width="2"  stroke-linecap="round"/>
            <line id="sec-hand" x1="60" y1="65" x2="60" y2="18" stroke="#b8973a" stroke-width="1.2" stroke-linecap="round"/>
            <circle cx="60" cy="60" r="3" fill="#b8973a"/>
          </svg>
        </div>
        <div class="clock-digital" id="clock-digital">--:--:--</div>
        <div class="clock-date-txt" id="clock-date">---</div>

      </div>`;

    function azurirajCasovnik() {
      const sad = new Date();
      const h = sad.getHours(), m = sad.getMinutes(), s = sad.getSeconds();

      // Analog
      const secDeg  = s * 6;
      const minDeg  = m * 6 + s * 0.1;
      const hrDeg   = (h % 12) * 30 + m * 0.5;

      function setRotation(id, deg) {
        const el = document.getElementById(id);
        if (!el) return;
        const rad = (deg - 90) * Math.PI / 180;
        const lengths = { 'hr-hand': 30, 'min-hand': 38, 'sec-hand': 42 };
        const len = lengths[id];
        const x2 = (60 + len * Math.cos(rad)).toFixed(2);
        const y2 = (60 + len * Math.sin(rad)).toFixed(2);
        el.setAttribute('x2', x2); el.setAttribute('y2', y2);
      }
      setRotation('hr-hand',  hrDeg);
      setRotation('min-hand', minDeg);
      setRotation('sec-hand', secDeg);

      // Digital
      const pad = n => String(n).padStart(2,'0');
      document.getElementById('clock-digital').textContent = `${pad(h)}:${pad(m)}:${pad(s)}`;

      // Dato på norsk
      const dani   = ['søn','man','tir','ons','tor','fre','lør'];
      const meseci = ['jan.','feb.','mar.','apr.','mai','jun.','jul.','aug.','sep.','okt.','nov.','des.'];
      document.getElementById('clock-date').textContent =
        `${dani[sad.getDay()]}, ${sad.getDate()}. ${meseci[sad.getMonth()]} ${sad.getFullYear()}`;
    }

    azurirajCasovnik();
    setInterval(azurirajCasovnik, 1000);

    // ══════════════════════════════════════════
    //  KALKULATOR FOR RENTES RENTE
    // ══════════════════════════════════════════
    (function() {
      const inp = {
        pocetni: document.getElementById('rng-pocetni'),
        mesecni: document.getElementById('rng-mesecni'),
        prinos:  document.getElementById('rng-prinos'),
        godine:  document.getElementById('rng-godine'),
      };

      function fmtKr(n) {
        if (n >= 1000000) return (n/1000000).toFixed(2).replace('.',',') + ' mill. kr';
        return Math.round(n).toLocaleString('nb-NO') + ' kr';
      }

      function izracunaj() {
        const P  = parseFloat(inp.pocetni.value);
        const M  = parseFloat(inp.mesecni.value);
        const r  = parseFloat(inp.prinos.value) / 100;
        const n  = parseInt(inp.godine.value);
        const rm = r / 12;

        document.getElementById('lbl-pocetni').textContent = fmtKr(P);
        document.getElementById('lbl-mesecni').textContent = M === 0 ? '0 kr' : fmtKr(M);
        document.getElementById('lbl-prinos').textContent  = inp.prinos.value + ' %';
        document.getElementById('lbl-godine').textContent  = n + ' år';

        const godišnje = Array.from({length: n+1}, (_, g) => {
          const mes = g * 12;
          return P * Math.pow(1+rm, mes) + (M === 0 ? 0 : M * (Math.pow(1+rm, mes)-1) / rm);
        });

        const krajnja = godišnje[n];
        const ulozeno = P + M * 12 * n;
        const kamata  = krajnja - ulozeno;

        document.getElementById('res-ukupno').textContent  = fmtKr(krajnja);
        document.getElementById('res-kamata').textContent  = fmtKr(kamata);
        document.getElementById('res-ulozeno').textContent = fmtKr(ulozeno);
        document.getElementById('res-mesecni').textContent = fmtKr(krajnja * r / 12);
        document.getElementById('res-multi').textContent   = (krajnja/ulozeno).toFixed(1) + '×';

        const svg = document.getElementById('calc-svg');
        if (!svg) return;
        const W = 300, H = 80, pad = 4;
        const maxV = Math.max(...godišnje);
        const pts1 = godišnje.map((v,i) => {
          const x = pad + (i/n)*(W-pad*2);
          const y = H-pad - (v/maxV)*(H-pad*2);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        const pts2 = Array.from({length:n+1},(_,g) => P+M*12*g).map((v,i) => {
          const x = pad + (i/n)*(W-pad*2);
          const y = H-pad - (v/maxV)*(H-pad*2);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        const lp = pts1.split(' ').pop();
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svg.innerHTML = `
          <defs>
            <linearGradient id="cg1" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#b8973a" stop-opacity="0.35"/>
              <stop offset="100%" stop-color="#b8973a" stop-opacity="0.05"/>
            </linearGradient>
          </defs>
          <polyline points="${pts1} ${W-pad},${H-pad} ${pad},${H-pad}" fill="url(#cg1)" stroke="none"/>
          <polyline points="${pts1}" fill="none" stroke="#b8973a" stroke-width="2" stroke-linejoin="round"/>
          <polyline points="${pts2}" fill="none" stroke="#5fba7d" stroke-width="1.2" stroke-dasharray="3,2"/>
          <circle cx="${lp.split(',')[0]}" cy="${lp.split(',')[1]}" r="3" fill="#b8973a"/>
          <line x1="${W-90}" y1="8" x2="${W-80}" y2="8" stroke="#b8973a" stroke-width="2"/>
          <text x="${W-76}" y="11" fill="#b8973a" font-size="7" font-family="monospace">Verdi</text>
          <line x1="${W-90}" y1="18" x2="${W-80}" y2="18" stroke="#5fba7d" stroke-width="1.5" stroke-dasharray="3,2"/>
          <text x="${W-76}" y="21" fill="#5fba7d" font-size="7" font-family="monospace">Investert</text>`;
      }

      Object.values(inp).forEach(el => el.addEventListener('input', izracunaj));
      izracunaj();
    })();

    // Quiz
    window.provjeri = function(btn, tacan) {
      document.querySelectorAll('.quiz-btn').forEach(b => {
        b.classList.remove('correct', 'wrong');
        b.disabled = true;
      });
      btn.classList.add(tacan ? 'correct' : 'wrong');
      const res = document.getElementById('quiz-result');
      if (res) {
        res.textContent = tacan
          ? '✓ Riktig! 72 ÷ 6 = 12 år. 72-regelen fungerer perfekt.'
          : '✗ Prøv igjen: 72 ÷ 6 = 12 år.';
        res.style.color = tacan ? '#5fba7d' : '#e06060';
      }
    };


    // ══════════ HOPP TIL TOPP / BUNN ══════════
    (function(){
      if (!document.querySelector('.article-content')) return;
      const box = document.createElement('div');
      box.className = 'skok';
      box.innerHTML =
        '<button type="button" data-smer="vrh" aria-label="Til toppen av artikkelen" title="Til toppen">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
          'stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>' +
        '</button>' +
        '<button type="button" data-smer="dno" aria-label="Til bunnen av artikkelen" title="Til bunnen">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
          'stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>' +
        '</button>';
      document.body.appendChild(box);

      const reduc = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const y = b.dataset.smer === 'vrh' ? 0 : document.body.scrollHeight;
        window.scrollTo({ top: y, behavior: reduc ? 'auto' : 'smooth' });
      });

      let tik;
      function osvezi(){
        const y = window.scrollY;
        const kraj = document.body.scrollHeight - window.innerHeight;
        box.classList.toggle('vidljiv', y > 400);
        box.children[0].style.display = y > 400 ? '' : 'none';
        box.children[1].style.display = (kraj - y) > 400 ? '' : 'none';
      }
      window.addEventListener('scroll', () => {
        if (tik) return;
        tik = requestAnimationFrame(() => { osvezi(); tik = null; });
      }, { passive: true });
      osvezi();
    })();

    // ══════════ OPPLESNING ══════════
    (function(){
      const traka = document.getElementById('audio-kontrole');
      if (!traka) return;

      const sint = window.speechSynthesis;
      const podrzano = !!sint && typeof SpeechSynthesisUtterance !== 'undefined';
      if (!podrzano) {
        traka.innerHTML = '<span class="audio-nepodrzano">Denne nettleseren støtter ikke opplesning.</span>';
        return;
      }

      const bPusti = traka.querySelector('[data-akcija="pusti"]');
      const bPauza = traka.querySelector('[data-akcija="pauza"]');
      const bStop  = traka.querySelector('[data-akcija="stop"]');
      const status = traka.querySelector('.audio-status');
      const natpis = bPusti.querySelector('span');

      // ── Tekstforberedelse ──
      const sadrzaj = document.querySelector('.article-content');
      const IZUZMI = '.citanje-traka, .formula-table, .skok, .art-chart svg, .serija';

      const blokovi = [...sadrzaj.querySelectorAll('h2, h3, h4, p, li, blockquote, figcaption')]
        .filter(el => !el.closest(IZUZMI))
        .filter(el => el.textContent.replace(/\s+/g,' ').trim().length > 1);

      // Lange avsnitt deles i setninger — Chrome kutter lange ytringer
      const delovi = [];
      blokovi.forEach(el => {
        const pun = el.textContent.replace(/\s+/g, ' ').trim();
        if (!pun) return;
        if (pun.length <= 220) { delovi.push({ el, tekst: pun }); return; }
        const recenice = pun.match(/[^.!?…]+[.!?…]*\s*/g) || [pun];
        let bafer = '';
        recenice.forEach(r => {
          if ((bafer + r).length > 220 && bafer) { delovi.push({ el, tekst: bafer.trim() }); bafer = r; }
          else bafer += r;
        });
        if (bafer.trim()) delovi.push({ el, tekst: bafer.trim() });
      });

      if (!delovi.length) { traka.querySelector('.audio-grupa, #audio-kontrole'); return; }

      let idx = 0, ide = false, pauza = false, cuvar = null, tekuci = null;

      // ── Stemmevalg (lastes asynkront) ──
      let glasovi = [];
      function ucitajGlasove(){ glasovi = sint.getVoices() || []; }
      ucitajGlasove();
      sint.addEventListener?.('voiceschanged', ucitajGlasove);
      if ('onvoiceschanged' in sint) sint.onvoiceschanged = ucitajGlasove;

      function izaberiGlas(){
        if (!glasovi.length) ucitajGlasove();
        const p = [/^nb/i, /^nn/i, /^no/i, /^(sv|da)/i];
        for (const re of p) { const g = glasovi.find(v => re.test(v.lang)); if (g) return g; }
        return null;
      }

      // ── Chrome avbryter tale etter ~15 s: holder den i live ──
      function pokreniCuvara(){
        zaustaviCuvara();
        cuvar = setInterval(() => {
          if (ide && !pauza && sint.speaking) { sint.pause(); sint.resume(); }
        }, 9000);
      }
      function zaustaviCuvara(){ if (cuvar) { clearInterval(cuvar); cuvar = null; } }

      function oznaci(el){
        document.querySelectorAll('.cita-se').forEach(x => x.classList.remove('cita-se'));
        if (!el) return;
        el.classList.add('cita-se');
        const r = el.getBoundingClientRect();
        if (r.top < 80 || r.bottom > innerHeight - 60)
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }

      const stanje = t => { if (status) status.textContent = t || ''; };

      function reci(){
        if (!ide) return;
        if (idx >= delovi.length) { zaustavi(true); return; }
        const { el, tekst } = delovi[idx];
        oznaci(el);
        const u = new SpeechSynthesisUtterance(tekst);
        const g = izaberiGlas();
        if (g) { u.voice = g; u.lang = g.lang; } else { u.lang = 'nb-NO'; }
        u.rate = 1; u.pitch = 1; u.volume = 1;
        u.onend = () => { if (ide && !pauza) { idx++; reci(); } };
        u.onerror = ev => {
          if (ev.error === 'interrupted' || ev.error === 'canceled') return;
          if (ide && !pauza) { idx++; reci(); }
        };
        tekuci = u;
        sint.speak(u);
        stanje((idx + 1) + ' / ' + delovi.length);
      }

      function pusti(){
        if (pauza) {                       // fortsett
          pauza = false; sint.resume(); pokreniCuvara();
        } else {                           // ny start
          ide = true;
          sint.cancel();                   // cancel er asynkron — kort forsinkelse
          setTimeout(() => { if (ide) { reci(); pokreniCuvara(); } }, 120);
        }
        ide = true;
        bPusti.hidden = true; bPauza.hidden = false; bStop.hidden = false;
        natpis.textContent = 'Lytt til artikkelen';
      }

      function pauziraj(){
        pauza = true; sint.pause(); zaustaviCuvara();
        bPusti.hidden = false; bPauza.hidden = true;
        natpis.textContent = 'Fortsett';
        stanje('pause');
      }

      function zaustavi(kraj){
        ide = false; pauza = false; idx = 0; tekuci = null;
        zaustaviCuvara(); sint.cancel(); oznaci(null);
        bPusti.hidden = false; bPauza.hidden = true; bStop.hidden = true;
        natpis.textContent = 'Lytt til artikkelen';
        stanje(kraj ? 'ferdig' : '');
        if (kraj) setTimeout(() => stanje(''), 2500);
      }

      bPusti.addEventListener('click', pusti);
      bPauza.addEventListener('click', pauziraj);
      bStop .addEventListener('click', () => zaustavi(false));

      document.addEventListener('visibilitychange', () => {
        if (document.hidden && ide && !pauza) pauziraj();
      });
      window.addEventListener('pagehide', () => { zaustaviCuvara(); sint.cancel(); });
      window.addEventListener('beforeunload', () => { zaustaviCuvara(); sint.cancel(); });
    })();
