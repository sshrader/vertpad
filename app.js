(function(){
  var $=function(id){return document.getElementById(id)};
  var st=null,pubkey=null,running=false,steps=[],coins=[];
  var NOCODE='The launch code is missing. Run npm run build on the server.';
  function short(a){return a.slice(0,4)+'…'+a.slice(-4)}
  function phantom(){var p=window.phantom&&window.phantom.solana;return p&&p.isPhantom?p:(window.solana&&window.solana.isPhantom?window.solana:null)}
  function say(t,cls){var m=$('msg');m.textContent=t||'';m.className='msg'+(cls?' '+cls:'')}
  function el(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e}

  /* ---------- tabs ---------- */
  var TABS=['explore','create','fees','guide'];
  function showTab(name){
    if(TABS.indexOf(name)<0)name='explore';
    TABS.forEach(function(t){$('tab-'+t).hidden=t!==name});
    [].slice.call(document.querySelectorAll('.nav a')).forEach(function(a){var on=a.dataset.tab===name;a.className=on?'on':'';if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  }
  document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[data-tab]');if(a){e.preventDefault();showTab(a.dataset.tab);try{history.replaceState(null,'','#'+a.dataset.tab)}catch(x){}window.scrollTo(0,0)}});
  showTab((location.hash||'').slice(1));

  /* ---------- 1 to 3 coin forms ---------- */
  function maxBatch(){return (st&&st.maxBatch)||3}
  function q(c,s){return c.box.querySelector(s)}
  var venue='launchlab';try{if(localStorage.getItem('vertpad-venue')==='pump')venue='pump'}catch(e){}
  var NAMES={launchlab:'Raydium LaunchLab',pump:'pump.fun'};
  function share(){return st&&st.pump?(st.pump.bps/100)+'%':''}
  function feeText(v){
    if(v==='pump')return st&&st.pump?'Vert Pad takes '+share()+' of each coin\u2019s creator fees and you keep the rest. The split is set inside the launch you approve. Nothing extra comes out of your first buy.':'';
    return 'Trading fees follow the Vert Pad platform settings on Raydium. Your creator fees collect in one vault for your wallet.';
  }
  function drawVenue(){
    var off=!!st&&!st.pump;if(off&&venue==='pump')venue='launchlab';
    ['launchlab','pump'].forEach(function(v){var b=$('v-'+v);b.className='venue'+(venue===v?' on':'');b.setAttribute('aria-pressed',venue===v?'true':'false');b.disabled=running||(v==='pump'&&off)});
    $('vpumpnote').textContent=off?'Not set up on this site yet':'Bonding curve on pump.fun';
    $('vfee').textContent=feeText(venue);
  }
  ['launchlab','pump'].forEach(function(v){$('v-'+v).addEventListener('click',function(){if(running)return;venue=v;try{localStorage.setItem('vertpad-venue',v)}catch(e){}$('review').hidden=true;drawVenue()})});
  var cards=null,search=0; // AI suggestion cards on screen
  function symbolOf(c){return q(c,'.tk').value.trim().toUpperCase().replace(/^\$/,'')}
  function buyOf(c){var v=q(c,'.buy').value.trim().replace(',','.')||'0';return /^\./.test(v)?'0'+v:v}
  // Three slots at the top show the batch as it fills. An empty slot adds a coin.
  function drawRail(){
    var r=$('rail');r.textContent='';
    for(var i=0;i<maxBatch();i++){(function(c,i){
      var b=el('button','slot'+(c?' full':''));b.type='button';b.disabled=!c&&(running||i>coins.length);
      var pic=el('span','pic2',c&&c.logo?'':c?String(i+1):'+');if(c&&c.logo)pic.style.backgroundImage='url('+c.logo+')';b.appendChild(pic);
      var t=el('span','txt');t.appendChild(el('b',null,c?(symbolOf(c)?'$'+symbolOf(c):'Coin '+(i+1)):'Add coin '+(i+1)));
      t.appendChild(el('small',null,c?'First buy '+buyOf(c)+' SOL':'Empty slot'));b.appendChild(t);
      b.addEventListener('click',function(){if(c){c.box.scrollIntoView({behavior:'smooth',block:'start'});q(c,'.nm').focus({preventScroll:true})}else if(!running){$('review').hidden=true;addCoin()}});
      r.appendChild(b);
    })(coins[i],i)}
  }
  function redraw(){
    drawRail();drawVenue();
    coins.forEach(function(c,i){q(c,'.title').textContent='Coin '+(i+1)+(symbolOf(c)?': $'+symbolOf(c):'');q(c,'.remove').hidden=coins.length<2;q(c,'.buyhint').textContent='0 to '+((st&&st.maxBuy)||5)+' SOL'});
    $('add').disabled=running||coins.length>=maxBatch();$('addnote').textContent=coins.length+' of '+maxBatch();
    var total=coins.reduce(function(s,c){return s+(+buyOf(c)||0)},0);
    $('summary').textContent=coins.length+' coin'+(coins.length>1?'s':'')+' · first buys '+(+total.toFixed(3))+' SOL';
    $('go').textContent='Launch '+coins.length+' coin'+(coins.length>1?'s':'');
    if(cards)markCards();
  }
  function squareTo(im,px){var c=document.createElement('canvas');c.width=c.height=px;var x=c.getContext('2d'),s=Math.min(im.width,im.height);x.drawImage(im,(im.width-s)/2,(im.height-s)/2,s,s,0,0,px,px);return c.toDataURL('image/png')}
  // The image is squared to a PNG in the browser.
  function showImage(c,url){c.logo=url;var th=q(c,'.thumb');th.style.backgroundImage=url?'url('+url+')':'';th.textContent=url?'':'◇';drawRail()}
  function loadImage(c,src,done){
    var my=++c.token,im=new Image();showImage(c,null);
    im.onload=function(){
      done();if(my!==c.token)return;
      if(im.width<64||im.height<64){say('That image is too small (64 px at least).','err');return}
      var d=null;[512,384,256].some(function(px){d=squareTo(im,px);return d.length<1.4*1024*1024});
      showImage(c,d);say('');
    };
    im.onerror=function(){done();if(my===c.token)say('That file could not be read as an image.','err')};
    im.src=src;
  }
  function pickImage(c){
    var input=q(c,'.logofile'),f=input.files&&input.files[0];
    if(!f){c.token++;showImage(c,null);return}
    if(f.size>8*1024*1024){c.token++;showImage(c,null);say('That image is too large (8 MB at most).','err');input.value='';return}
    var u=URL.createObjectURL(f);loadImage(c,u,function(){URL.revokeObjectURL(u)});
  }
  function addCoin(){
    if(coins.length>=maxBatch())return;
    var box=$('coinform').content.firstElementChild.cloneNode(true),c={box:box,logo:null,token:0};
    coins.push(c);$('coins').appendChild(box);
    if($('aiall').checked)q(c,'.nm').value=$('ainame').value.trim();
    q(c,'.logofile').addEventListener('change',function(){pickImage(c)});
    q(c,'.aifill').addEventListener('click',function(){fillCoin(c)});
    box.addEventListener('input',function(){$('review').hidden=true;redraw()});
    q(c,'.remove').addEventListener('click',function(){if(running)return;coins.splice(coins.indexOf(c),1);box.remove();$('review').hidden=true;redraw()});
    redraw();
  }
  $('add').addEventListener('click',function(){$('review').hidden=true;addCoin()});
  addCoin();

  /* ---------- AI ideas: suggestions that can be put into the slots ---------- */
  function aiSay(t,cls){var m=$('aimsg');m.textContent=t||'';m.className='msg'+(cls?' '+cls:'')}
  function isBlank(c){return !c.logo&&!q(c,'.nm').value.trim()&&!q(c,'.tk').value.trim()}
  // "Use for all coins": the name typed in the AI box goes on every coin, including ones added later.
  function sharedName(){return $('aiall').checked?$('ainame').value.trim():''}
  function applyName(fill){
    var n=sharedName();if(!n||running)return;
    if(fill)while(coins.length<maxBatch())addCoin();
    coins.forEach(function(c){q(c,'.nm').value=n});
    $('review').hidden=true;redraw();
  }
  $('aiall').addEventListener('change',function(){
    if(this.checked&&!$('ainame').value.trim()){aiSay('Type a coin name and it goes on all '+maxBatch()+' coins.');return}
    applyName(true);aiSay(this.checked?'The name is on all '+coins.length+' coins.':'',this.checked?'ok':'');
  });
  $('ainame').addEventListener('input',function(){applyName(false)});
  $('ainame').addEventListener('change',function(){applyName(true)});

  cards=[];
  function setLogo(c,url){q(c,'.logofile').value='';if(url)loadImage(c,url,function(){});else{c.token++;showImage(c,null)}$('review').hidden=true}
  function holds(i){return i.coin&&coins.indexOf(i.coin)>=0&&symbolOf(i.coin)===i.symbol}
  // Puts one suggestion's ticker and logo into the chosen slot.
  function useIdea(idea,n){
    if(running)return;
    while(coins.length<=n&&coins.length<maxBatch())addCoin();
    var c=coins[n];if(!c)return;
    // Each coin needs its own ticker, so choosing another slot moves it.
    coins.forEach(function(o){if(o!==c&&symbolOf(o)===idea.symbol){q(o,'.tk').value='';setLogo(o,null)}});
    cards.forEach(function(k){if(k.idea!==idea&&k.idea.coin===c)k.idea.coin=null});
    idea.coin=c;
    q(c,'.nm').value=sharedName()||idea.name;q(c,'.tk').value=idea.symbol;
    if(!q(c,'.ds').value.trim()||q(c,'.ds').value===c.aiText){q(c,'.ds').value=c.aiText=idea.description}
    setLogo(c,idea.image||null);redraw();
    aiSay('$'+idea.symbol+' is in slot '+(n+1)+'.'+(idea.image?'':' Its logo will appear when it is ready.'),'ok');
    if(!idea.image)idea.draw();
  }
  function markCards(){
    cards.forEach(function(k){k.slots.forEach(function(b,i){var on=holds(k.idea)&&coins.indexOf(k.idea.coin)===i;b.classList.toggle('go',!!on);b.setAttribute('aria-pressed',on?'true':'false');b.disabled=running||i>=maxBatch()})});
  }
  function ideaCard(idea){
    var card=el('div','aicard'),pic=el('div','aipic','No logo yet');card.appendChild(pic);
    card.appendChild(el('b',null,idea.name));card.appendChild(el('span','tick','$'+idea.symbol));card.appendChild(el('p','note',idea.description));
    var mk=el('button','btn','Make logo');mk.type='button';var top=el('div','row');top.appendChild(mk);card.appendChild(top);
    var row=el('div','row slotrow'),slots=[];row.appendChild(el('span','note','Use in'));
    for(var i=0;i<maxBatch();i++){(function(i){var b=el('button','btn','Slot '+(i+1));b.type='button';b.addEventListener('click',function(){useIdea(idea,i)});slots.push(b);row.appendChild(b)})(i)}
    card.appendChild(row);
    var busy=null;
    // One drawing at a time per card; resolves to false if no logo could be made.
    idea.draw=function(){
      if(busy)return busy;
      mk.disabled=true;mk.textContent='Drawing…';if(!idea.image)pic.textContent='Drawing…';
      busy=post('/api/ai/logo',{name:idea.name,brief:idea.logo||idea.description||idea.name},null,130000).then(function(r){
        busy=null;mk.disabled=false;
        if(!r.ok||!/^data:image\/(png|jpeg);base64,/.test(r.json.image||'')){mk.textContent=idea.image?'New logo':'Make logo';if(!idea.image)pic.textContent='No logo yet';aiSay(r.json.error||'Could not make a logo.','err');return false}
        idea.image=r.json.image;pic.textContent='';pic.style.backgroundImage='url('+idea.image+')';mk.textContent='New logo';
        // Already in a slot: give that coin the new logo.
        if(!running&&holds(idea))setLogo(idea.coin,idea.image);
        return true;
      });
      return busy;
    };
    mk.addEventListener('click',function(){aiSay('');idea.draw()});
    cards.push({idea:idea,slots:slots});
    return card;
  }
  async function getIdeas(){
    var theme=$('aiidea').value.trim(),name=$('ainame').value.trim(),b=$('aigo');if(b.disabled)return;
    if(!name&&theme.length<3){aiSay('Describe your idea or type a coin name.','err');return}
    applyName(true);
    var my=++search;b.disabled=true;b.textContent='Thinking…';aiSay('');
    var r=await post('/api/ai/ideas',name?{keepName:true,idea:name,about:theme}:{idea:theme},null,60000);
    b.disabled=false;b.textContent='Get tickers and logos';
    if(!r.ok){aiSay(r.json.error||'Could not get ideas.','err');return}
    var box=$('aicards');box.textContent='';cards=[];(r.json.coins||[]).forEach(function(c){box.appendChild(ideaCard(c))});$('aifine').hidden=false;markCards();
    // Draw the logos one after another, so each ticker can be picked with its picture.
    var list=cards.slice();
    for(var i=0;i<list.length&&my===search;i++){if(!list[i].idea.image&&!(await list[i].idea.draw()))break}
  }
  $('aigo').addEventListener('click',getIdeas);
  ['aiidea','ainame'].forEach(function(id){$(id).addEventListener('keydown',function(e){if(e.key==='Enter')getIdeas()})});

  /* ---------- state from the server ---------- */
  function ago(at){var s=Math.max(0,Math.round((Date.now()-at)/1000));if(s<45)return 'just now';if(s<3600)return Math.round(s/60)+' min ago';if(s<86400)return Math.round(s/3600)+' h ago';return Math.round(s/86400)+' d ago'}
  var B58=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  var all=[],filter='',tickerKey='';
  function picture(r){var im=el('img');im.src=r.image||'/favicon.svg';im.alt='';im.loading='lazy';return im}
  function drawGrid(){
    var g=$('grid'),q=$('search').value.trim().toLowerCase().replace(/^\$/,'');g.textContent='';
    var list=all.filter(function(r){return(!filter||r.venue===filter)&&(!q||(r.name+' '+r.symbol).toLowerCase().indexOf(q)>=0)});
    list.forEach(function(r){
      var a=el('a','coincard');a.href='/coin/'+r.mint;a.appendChild(picture(r));
      var t=el('div');t.appendChild(el('b',null,r.name||('$'+r.symbol)));t.appendChild(el('span','tick','$'+r.symbol));
      var m=el('span','meta2');m.appendChild(el('span','chip',r.venue==='pump'?'pump.fun':'LaunchLab'));m.appendChild(el('span','note',ago(r.at)));t.appendChild(m);
      if(r.dev)t.appendChild(el('span','note mono','by '+r.dev));
      a.appendChild(t);g.appendChild(a);
    });
    var e=$('lempty');e.hidden=!!list.length;e.textContent=all.length?'No coin matches that.':'No coins have been launched here yet. Press Launch coins to make the first.';
  }
  // The newest coins drift past under the headline. Redrawn only when they change, so the motion does not restart.
  function drawTicker(){
    var items=all.slice(0,12),key=items.map(function(r){return r.mint}).join();$('ticker').hidden=!items.length;
    if(key===tickerKey)return;tickerKey=key;
    var k=$('trk');k.textContent='';
    for(var n=0;n<2;n++)items.forEach(function(r){
      var a=el('a','pill');a.href='/coin/'+r.mint;a.appendChild(picture(r));a.appendChild(el('b',null,'$'+r.symbol));a.appendChild(el('span',null,(NAMES[r.venue]||'')+', '+ago(r.at)));
      if(n){a.setAttribute('aria-hidden','true');a.tabIndex=-1}k.appendChild(a);
    });
    k.style.animationDuration=Math.max(18,items.length*6)+'s';
    $('ticker').classList.toggle('move',items.length>3);
  }
  function drawLaunches(list,count){
    all=(list||[]).filter(function(r){return B58.test(r.mint||'')});
    $('lcount').textContent=count?count+' coin'+(count===1?'':'s')+' launched here.':'';
    drawGrid();drawTicker();
  }
  $('search').addEventListener('input',drawGrid);
  $('filters').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;filter=b.dataset.f;[].slice.call(this.children).forEach(function(x){x.className='f'+(x===b?' on':'')});drawGrid()});
  function refresh(){
    return fetch('/api/state').then(function(r){return r.json()}).then(function(j){
      st=j;window.VERTPAD_DEVNET_PROXY=!!j.devnetProxy;var main=j.cluster==='mainnet';
      $('net').textContent=main?'Solana Mainnet':'Solana Devnet';$('net').className=main?'main':'';
      $('fnet').textContent=main?'mainnet, with real SOL':'devnet, which is free test money';
      $('air').hidden=main;$('aibox').hidden=!j.ai;document.body.classList.toggle('hasai',!!j.ai);
      if(j.ca){$('cabar').hidden=false;$('catext').textContent=j.ca}
      redraw();drawLaunches(j.launches,j.count);
    }).catch(function(){say('Could not load the launchpad. Refresh in a minute.','err')});
  }
  refresh();setInterval(function(){if(!running)refresh()},30000);
  $('cacopy').addEventListener('click',function(){copy(this,$('catext').textContent)});
  function copy(b,t){try{navigator.clipboard.writeText(t).then(function(){b.textContent='Copied'},function(){b.textContent='Select and copy'})}catch(e){b.textContent='Select and copy'}}

  function connect(){
    var p=phantom();
    if(!p){say('Phantom was not found in this browser.','err');return Promise.resolve()}
    return p.connect().then(function(r){pubkey=r.publicKey.toString();$('wlabel').textContent=short(pubkey);$('wbtn').classList.add('on')}).catch(function(){say('The connection request was declined.','err')});
  }
  $('wbtn').addEventListener('click',connect);

  /* ---------- review ---------- */
  function check(){
    if(!st)return 'The launchpad is still loading. Try again in a moment.';
    var seen={};
    for(var i=0;i<coins.length;i++){
      var c=coins[i],n='Coin '+(i+1)+': ',s=symbolOf(c),b=buyOf(c);
      if(!q(c,'.nm').value.trim())return n+'add a name.';
      if(!/^[A-Za-z0-9._-]{1,10}$/.test(s))return n+'the ticker needs 1 to 10 letters or digits.';
      if(seen[s])return n+'each coin needs its own ticker.';seen[s]=1;
      if(!/^\d{1,2}(\.\d{1,3})?$/.test(b)||+b>st.maxBuy)return n+'the first buy must be from 0 to '+st.maxBuy+' SOL.';
      if(!c.logo)return n+'choose an image.';
    }
    return '';
  }
  $('rev').addEventListener('click',function(){
    var e=check();if(e){say(e,'err');return}
    say('');var L=$('rvlist');L.textContent='';var total=0;
    coins.forEach(function(c){
      var row=el('div','rv'),im=el('img');im.src=c.logo;im.alt='';row.appendChild(im);
      var d=el('dl');function kv(k,v){d.appendChild(el('dt',null,k));d.appendChild(el('dd',null,v))}
      kv('Coin',q(c,'.nm').value.trim()+' ($'+symbolOf(c)+')');kv('First buy',buyOf(c)+' SOL');if(q(c,'.ds').value.trim())kv('Description',q(c,'.ds').value.trim());
      total+=+buyOf(c);row.appendChild(d);row.style.marginBottom='10px';L.appendChild(row);
    });
    $('rvvenue').textContent='Launching on '+NAMES[venue]+'. '+feeText(venue);
    $('rvnote').textContent=venue==='pump'?'The first time on this wallet, you are asked to approve a one-time lookup table (it lets each launch fit in one transaction). Then your wallet asks you to approve all the launches together. Each coin succeeds or fails on its own.':'Your wallet asks you to approve all the launch transactions together. Nothing is sent before that. Each coin succeeds or fails on its own.';
    $('rvtotal').textContent=(st.cluster==='mainnet'?'Solana MAINNET (real SOL)':'Solana Devnet (test SOL)')+' · first buys '+(+total.toFixed(3))+' SOL plus network fees and rent for '+coins.length+' coin'+(coins.length>1?'s':'');
    $('review').hidden=false;$('review').scrollIntoView({behavior:'smooth',block:'nearest'});
  });
  $('edit').addEventListener('click',function(){$('review').hidden=true});

  /* ---------- logs and requests ---------- */
  function stepper(box,list){
    function draw(){box.textContent='';list.forEach(function(s){var d=el('div',s.st==='run'?'':s.st);d.appendChild(document.createTextNode(s.t+(s.d?': '+s.d:(s.st==='run'?'…':''))));if(s.href&&/^https:\/\//.test(s.href)){var a=el('a',null,' view');a.href=s.href;a.target='_blank';a.rel='noopener';d.appendChild(a)}box.appendChild(d)})}
    draw();
    return function(t){var s={t:t,d:'',st:'run'};list.push(s);draw();return function(stt,d,href){s.st=stt;s.d=d||'';s.href=href||'';draw()}};
  }
  function post(path,body,token,wait){var ac=new AbortController(),tm=setTimeout(function(){ac.abort()},wait||45000);return fetch(path,{method:'POST',signal:ac.signal,headers:Object.assign({'Content-Type':'application/json'},token?{Authorization:'Bearer '+token}:{}),body:JSON.stringify(body||{})}).then(function(r){clearTimeout(tm);return r.json().catch(function(){return{}}).then(function(j){return{ok:r.ok,status:r.status,json:j}})},function(){clearTimeout(tm);return{ok:false,status:0,json:{error:'The server did not answer.'}}})}
  function b64(u8){var s='';for(var i=0;i<u8.length;i++)s+=String.fromCharCode(u8[i]);return btoa(s)}

  $('air').addEventListener('click',async function(){
    if(!window.VertPadLaunch){say(NOCODE,'err');return}
    if(!pubkey)await connect();if(!pubkey)return;
    var s=stepper($('log'),[])('Faucet');
    try{await window.VertPadLaunch.airdrop(pubkey,1);s('ok','1 devnet SOL requested')}catch(e){s('err','The faucet did not answer. Try https://faucet.solana.com')}
  });

  /* ---------- creator fees ---------- */
  var feeBusy=false;
  function feeRow(text,label,on,run){
    var row=el('div','feerow');row.appendChild(el('span',null,text));
    var b=el('button','btn'+(on?' go':''),label);b.type='button';b.disabled=!on;row.appendChild(b);$('feelist').appendChild(row);
    b.addEventListener('click',async function(){
      if(feeBusy)return;b.disabled=true;
      try{await run(stepper($('feelog'),[]))}catch(e){console.error(e)}
      checkFees(true);
    });
  }
  async function checkFees(keepLog){
    if(feeBusy||!st)return;
    if(!window.VertPadLaunch){$('feelog').textContent=NOCODE;return}
    if(!pubkey)await connect();if(!pubkey)return;
    feeBusy=true;$('feechk').disabled=true;$('feelist').textContent='';
    var step=keepLog?function(){return function(){}}:stepper($('feelog'),[]),d=step('Reading your fees'),L=window.VertPadLaunch,failed=0;
    try{
      var mine=(await fetch('/api/state?wallet='+encodeURIComponent(pubkey)).then(function(r){return r.json()})).mine||[];
      var wallet=function(){return{cluster:st.cluster,programId:st.program,wallet:phantom(),user:pubkey}};
      try{
        var n=await L.creatorFees(st.cluster,st.program,pubkey);
        feeRow('Raydium LaunchLab creator vault: '+n.toFixed(6)+' SOL','Claim',n>0,function(s){return L.claimCreatorFees(wallet(),s)});
      }catch(e){console.error(e);failed++}
      try{
        var p=await L.pumpCreatorFees(st.cluster,pubkey);
        if(p>0||mine.some(function(r){return r.venue==='pump'}))feeRow('pump.fun creator vault: '+p.toFixed(6)+' SOL','Claim',p>0,function(s){return L.claimPumpCreatorFees(wallet(),s)});
      }catch(e){console.error(e);failed++}
      var split=mine.filter(function(r){return r.venue==='pump'&&r.shareBps>0});
      for(var i=0;i<split.length;i++){
        await (async function(r){
          try{
            var w=await L.pumpCoinFees(st.cluster,r.mint);
            feeRow('$'+r.symbol+' on pump.fun: '+w.toFixed(6)+' SOL waiting. Your part is '+((10000-r.shareBps)/100)+'%.','Pay out',w>0,function(s){return L.payOutPumpFees(Object.assign(wallet(),{mint:r.mint}),s)});
          }catch(e){console.error(e);failed++}
        })(split[i]);
      }
      d(failed?'warn':'ok',failed?'Some fees could not be read. Try again.':mine.length+' coin'+(mine.length===1?'':'s')+' launched here from this wallet');
    }catch(e){console.error(e);d('err','Could not read your fees. Try again.')}
    feeBusy=false;$('feechk').disabled=false;
  }
  $('feechk').addEventListener('click',function(){checkFees(false)});

  /* ---------- the launch ---------- */
  // Trading sites a coin can be opened on after launch. The mint address goes on the end.
  var SITES={gmgn:{name:'GMGN',url:'https://gmgn.ai/sol/token/'},padre:{name:'Padre',url:'https://trade.padre.gg/trade/solana/'}};
  // A tab opened ahead of time says what it is waiting for.
  function waitingTab(symbol,site){
    var w=null;try{w=window.open('about:blank','_blank')}catch(e){}
    if(w){try{w.document.title='Waiting for $'+symbol;w.document.body.style.cssText='font:16px sans-serif;padding:24px';w.document.body.textContent='Waiting for $'+symbol+' to launch. Approve it in your wallet; this tab then opens '+SITES[site].name+'.'}catch(e2){}}
    return w;
  }
  function resultBox(r,token,tab,site,step,where){
    var box=el('div','result on');
    if(!r.ok&&!r.unknown){box.classList.add('bad');box.appendChild(el('div',null,'$'+r.symbol+' did not launch: '+r.error));if(tab){try{tab.close()}catch(e){}}return box}
    var M=r.mint;
    box.appendChild(el('div',null,r.ok?'$'+r.symbol+' is live. Mint address:':'$'+r.symbol+' is not confirmed yet. Check Explorer before launching it again. Mint address:'));
    var m=el('div',null,M);m.className='mint';box.appendChild(m);
    var cp=el('button','cp','Copy');cp.type='button';cp.onclick=function(){copy(cp,M)};box.appendChild(cp);
    var a=el('a',null,st.cluster==='mainnet'?(where==='pump'?'Open on pump.fun':'Open on Raydium'):'Open on Solana Explorer (devnet)');a.href=st.cluster==='mainnet'?(where==='pump'?'https://pump.fun/coin/':'https://raydium.io/launchpad/token/?mint=')+M:'https://explorer.solana.com/address/'+M+'?cluster=devnet';a.target='_blank';a.rel='noopener';a.style.marginLeft='12px';box.appendChild(a);
    var note=!r.ok?r.error:r.splitError?'The coin was created, but its fee split did not go through: '+r.splitError+' Press Add fee split, then it is listed.':r.buyError?'WARNING: the coin was created but your first buy did not go through: '+r.buyError:!r.atomic?'WARNING: the launch and your first buy were separate transactions, so someone could have bought in between.':'';
    if(note){var w=el('div','note',note);w.style.marginTop='8px';box.appendChild(w)}
    var status=el('div','note','Adding it to Explore…');status.style.marginTop='8px';box.appendChild(status);
    var actions=el('div','row');box.appendChild(actions);
    var retry=el('button','btn','Try listing again');retry.type='button';retry.hidden=true;actions.appendChild(retry);
    async function list(){
      retry.disabled=true;
      var s=step('List $'+r.symbol),res=await post('/api/launched',{id:r.id,mint:M,signature:r.signature,splitSignature:r.splitSignature||''},token);
      if(res.ok){s('ok','listed on Explore');status.textContent='Listed on Explore.';retry.hidden=true;
        var o=el('a','btn go','Open coin page');o.href='/coin/'+M;o.target='_blank';o.rel='noopener';actions.insertBefore(o,actions.firstChild);refresh()}
      else{s('warn',res.json.error||'Could not confirm.');status.textContent=res.json.error||'Could not list it yet.';retry.hidden=false;retry.disabled=false}
    }
    retry.onclick=list;
    if(r.ok&&r.splitError){
      status.textContent='Not listed until the fee split is added.';
      var fix=el('button','btn go','Add fee split');fix.type='button';actions.appendChild(fix);
      fix.onclick=async function(){
        fix.disabled=true;
        try{r.splitSignature=await window.VertPadLaunch.addPumpSplit({cluster:st.cluster,wallet:phantom(),user:pubkey,platform:st.pump,mint:M},step);fix.remove();list()}catch(e){console.error(e);fix.disabled=false}
      };
    }else if(r.signature)box.listing=list();
    if(site){
      var to=SITES[site],gu=to.url+M,opened=false;
      try{if(tab&&!tab.closed){try{tab.opener=null}catch(e7){}tab.location.href=gu;opened=true}}catch(e5){}
      var ga=el('a','btn',opened?to.name+' opened in a new tab. Open it again':'Open on '+to.name);ga.href=gu;ga.target='_blank';ga.rel='noopener';actions.appendChild(ga);
      if(!opened)box.appendChild(el('div','note','Your browser did not open '+to.name+' by itself (pop-ups are often blocked). Press the button, and allow pop-ups for this site.'));
    }
    return box;
  }

  $('go').addEventListener('click',async function(){
    if(running||!st)return;
    var bad=check();if(bad){say(bad,'err');$('review').hidden=true;return}
    say('');$('results').textContent='';
    var step=stepper($('log'),[]);
    if(!window.VertPadLaunch){say(NOCODE,'err');return}
    // Coins set to open on a trading site (and every coin of the founder wallet on mainnet, on GMGN unless set otherwise) get a tab now, while the click still counts.
    // Each tab is pointed at its site once the coin exists.
    var founderMain=!!(st.founder&&pubkey&&short(pubkey)===st.founder.short)&&st.cluster==='mainnet';
    var sites=coins.map(function(c){var v=q(c,'.og').value;return SITES[v]?v:founderMain?'gmgn':''});
    var tabs=coins.map(function(c,i){return sites[i]?waitingTab(symbolOf(c),sites[i]):null});
    var where=venue;running=true;$('go').disabled=$('rev').disabled=true;redraw();
    var token=null,sent=false;
    try{
      if(!pubkey){await connect();if(!pubkey)return}
      var p=phantom();
      founderMain=!!(st.founder&&short(pubkey)===st.founder.short)&&st.cluster==='mainnet';
      var s1=step('Sign in');
      var ch=await post('/api/challenge',{wallet:pubkey});
      if(!ch.ok){s1('err',ch.json.error||'server replied '+ch.status);return}
      var signed;
      try{signed=await p.signMessage(new TextEncoder().encode(ch.json.message),'utf8')}catch(e){s1('err','The signature request was declined.');return}
      var rs=await post('/api/reserve',{wallet:pubkey,nonce:ch.json.nonce,signature:b64(signed.signature||signed)});
      if(!rs.ok){s1('err',rs.json.error||'server replied '+rs.status);return}
      token=rs.json.token;s1('ok',short(pubkey));
      var batch=[];
      for(var i=0;i<coins.length;i++){
        var c=coins[i],sym=symbolOf(c),name=q(c,'.nm').value.trim(),s2=step('Details for $'+sym);
        var md=await post('/api/metadata',{logo:c.logo,name:name,symbol:sym,description:q(c,'.ds').value.trim(),twitter:q(c,'.tw').value.trim(),website:q(c,'.ws').value.trim()},token);
        if(!md.ok){s2('err',md.json.error||'server replied '+md.status);return}
        s2('ok','image and metadata saved');
        batch.push({id:md.json.id,name:name,symbol:sym,uri:md.json.uri,buySol:+buyOf(c)});
      }
      var results=await window.VertPadLaunch.launchBatch({venue:where,platform:st.pump,cluster:st.cluster,wallet:p,user:pubkey,programId:st.program,platformId:st.platformId,coins:batch},step);
      sent=results.some(function(r){return r.ok||r.unknown});
      results.forEach(function(r,i){$('results').appendChild(resultBox(r,token,tabs[i],sites[i]||(founderMain?'gmgn':''),step,where));tabs[i]=null});
      $('review').hidden=true;
    }catch(e){console.error(e);say((e&&e.message)||'The launch stopped. See the log.','err')}
    finally{
      tabs.forEach(function(w){if(w){try{w.close()}catch(e6){}}});
      if(token&&!sent)post('/api/release',{},token);
      running=false;$('go').disabled=$('rev').disabled=false;redraw();
    }
  });
})();
