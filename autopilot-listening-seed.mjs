/** Read-only, deterministic first A15 slice. It never uses provider calls or inferred dates. */
const key = value => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase("it");
const idOf = row => typeof row?.id === "string" && row.id.trim() ? row.id : null;
const collator = new Intl.Collator("it", {sensitivity:"base",numeric:true});
const rating = row => Number.isFinite(row.rating) && row.rating >= 0 && row.rating <= 5 ? row.rating : null;
const genreMap = row => {
 const values = [row.primary_genre, ...(Array.isArray(row.genres) ? row.genres : [])].filter(v=>typeof v==="string");
 return new Map(values.map(v=>[key(v),v.trim()]).filter(([k])=>k));
};
const add = (map, evidence, weight) => {
 if (evidence) map.set(evidence, Math.max(map.get(evidence) ?? 0, weight));
};
const pickedArtists = (ranked, limit) => {
 const used = new Set(), first = [], second = [];
 for(const candidate of ranked){
  const artist = key(candidate.album.artist) || candidate.album.id;
  (used.has(artist) ? second : first).push(candidate);
  used.add(artist);
 }
 return [...first,...second].slice(0,limit);
};
export function describeAlbumSuggestions(albums, {favoriteIds=[],durations={},minutes=null,limit=6,candidateIds=null,minRating=0}={}) {
 if (!Array.isArray(albums) || !Array.isArray(favoriteIds) || !Number.isInteger(limit) || limit < 1 || limit > 12
     || (candidateIds!==null&&!(candidateIds instanceof Set)) || !Number.isFinite(minRating) || minRating<0 || minRating>5
     || (minutes!==null&&(!Number.isInteger(minutes)||minutes<1||minutes>1440))) throw Error("Preferenze di ascolto non valide.");
 const favorites=new Set(favoriteIds), artists=new Map(), genres=new Map(), unique=new Map();
 for(const row of albums){
  const id=idOf(row);
  if(!id)continue;
  if(!unique.has(id))unique.set(id,row);
  else unique.set(id,null); // never infer from conflicting versions of the same ID
 }
 const valid=[...unique.values()].filter(Boolean);
 for(const row of valid){
  const vote=rating(row);
  if(row.status==="disliked" || vote!==null&&vote<3 || row.status==="queued")continue;
  const weight=(favorites.has(row.id)?5:0)+(row.status==="liked"?2:0)+(vote!==null&&vote>=4?vote-3:0);
  if(!weight)continue;
  add(artists,key(row.artist),weight);
  for(const genre of genreMap(row).keys())add(genres,genre,weight);
 }
 const rated=(items)=>items.sort((a,b)=>b.score-a.score||collator.compare(a.album.artist,b.album.artist)||collator.compare(a.album.name,b.album.name)||a.album.id.localeCompare(b.album.id,"en"));
 let missingDuration=0,overTime=0;
 const candidates=[];
 for(const album of valid){
  if(album.status!=="queued"||candidateIds!==null&&!candidateIds.has(album.id)||rating(album)!==null&&rating(album)<3
     || minRating>0&&(rating(album)===null||rating(album)<minRating))continue;
  const duration=Object.hasOwn(durations,album.id)&&Number.isSafeInteger(durations[album.id])&&durations[album.id]>0?durations[album.id]:null;
  if(minutes!==null&&duration===null){missingDuration++;continue;}
  if(minutes!==null&&duration>minutes*60000){overTime++;continue;}
  const weight=artists.get(key(album.artist))??0;
  const matched=[...genreMap(album)].flatMap(([genre,label])=>genres.has(genre)?[{genre,label,weight:genres.get(genre)}]:[])
    .sort((a,b)=>b.weight-a.weight||collator.compare(a.label,b.label)).slice(0,2);
  const favorite=favorites.has(album.id), vote=rating(album);
  const reasons=[];
  if(favorite)reasons.push({code:"favorite"});
  if(weight)reasons.push({code:"artist"});
  if(matched.length)reasons.push({code:"genres",labels:matched.map(v=>v.label)});
  if(vote!==null&&vote>=4)reasons.push({code:"ownRating",value:vote});
  if(!reasons.length)reasons.push({code:"queued"});
  candidates.push({album,duration,reasons,score:(favorite?12:0)+weight*2+matched.reduce((n,r)=>n+r.weight,0)+(vote??0)});
 }
 return {items:pickedArtists(rated(candidates),limit),missingDuration,overTime,hasTaste:artists.size>0||genres.size>0};
}
