set -euo pipefail
sha=70d85649520e6ba09fd4fb13f0a18c8ab2e82dcf
tag=financemdm-better-auth:verify-70d856495
[[ "$(docker image inspect "$tag" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" == "$sha" ]]
suffix="$(openssl rand -hex 5)"
net=ba-local-$suffix
db=ba-pg-$suffix
app=ba-app-$suffix
tmp=$(mktemp -d /tmp/ba-image-smoke.XXXXXX)
trap 'docker rm -f -v "$app" "$db" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true' EXIT
export POSTGRES_PASSWORD="$(openssl rand -hex 24)" POSTGRES_DB=tcp_test_better_auth_image
echo "::add-mask::$POSTGRES_PASSWORD"
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$db:5432/$POSTGRES_DB"
export JWT_SECRET="$(openssl rand -hex 32)" REFRESH_JWT_SECRET="$(openssl rand -hex 32)"
echo "::add-mask::$DATABASE_URL"
echo "::add-mask::$JWT_SECRET"
echo "::add-mask::$REFRESH_JWT_SECRET"
docker network create "$net" >/dev/null
docker run --detach --rm --name "$db" --network "$net" -e POSTGRES_PASSWORD -e POSTGRES_DB postgres:17 >/dev/null
for i in $(seq 1 30); do
 if docker exec "$db" pg_isready -U postgres -d "$POSTGRES_DB" >/dev/null 2>&1; then break; fi
 sleep 2
done
[[ "$(docker exec "$db" psql -U postgres -d "$POSTGRES_DB" -Atc 'select current_database()')" == "$POSTGRES_DB" ]]
docker run --rm --network "$net" -e DATABASE_URL --entrypoint pnpm "$tag" exec prisma migrate deploy >"$tmp/migrate.log" 2>&1 || { tail -30 "$tmp/migrate.log"; exit 2; }
grep -E 'migrations found|successfully applied' "$tmp/migrate.log"
export SYNTHETIC_PASSWORD="$(openssl rand -hex 24)"
echo "::add-mask::$SYNTHETIC_PASSWORD"
hash=$(docker run --rm --network none -e SYNTHETIC_PASSWORD --entrypoint node "$tag" -e 'console.log(require("bcryptjs").hashSync(process.env.SYNTHETIC_PASSWORD, 4))')
docker exec -i "$db" psql -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v "hash=$hash" <<'SQL'
INSERT INTO "User" ("id", "userId", "name", "email", "password", "role", "isActive", "onboardingStatus", "updatedAt", "emailVerified", "emailVerifiedAt")
VALUES ('ba-image-fixture', 'ba-image-fixture', 'Synthetic', 'ba-image-fixture@fixture.test', :'hash', 'admin', true, null, now(), true, now());
SQL
port=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
export BETTER_AUTH_URL="http://127.0.0.1:$port" RAILWAY_GIT_COMMIT_SHA="$sha"
docker run --detach --rm --name "$app" --network "$net" -p "127.0.0.1:$port:8080" \
 -e PORT=8080 -e DEPLOYMENT_ENVIRONMENT=local-verification -e RAILWAY_GIT_COMMIT_SHA \
 -e DATABASE_URL -e JWT_SECRET -e REFRESH_JWT_SECRET -e BETTER_AUTH_URL "$tag" >/dev/null
for i in $(seq 1 40); do
 if curl -fsS --max-time 2 "$BETTER_AUTH_URL/api/health" >"$tmp/health.json" 2>/dev/null; then break; fi
 if [[ "$(docker inspect --format '{{.State.Running}}' "$app" 2>/dev/null || true)" != "true" ]]; then break; fi
 sleep 2
done
if ! test -s "$tmp/health.json"; then docker logs "$app" 2>&1 | tail -35 || true; exit 4; fi
docker logs "$app" 2>&1 | grep -E 'Schema sync disabled|Checking Prisma migration status|Ready in' || true
node <<'JS'
const assert = require('node:assert/strict');
const base = process.env.BETTER_AUTH_URL;
const email = 'ba-image-fixture@fixture.test';
const password = process.env.SYNTHETIC_PASSWORD;
async function req(path, {body,token,method}={}) {
 const res = await fetch(base+path,{method: method ?? (body===undefined?'GET':'POST'),headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 return {r:res, json:await res.json()};
}
function ensure(result,status,name){assert.equal(result.r.status,status,name);console.log(name+': '+status);return result.json.data??result.json;}
(async()=>{
 const h=ensure(await req('/api/health'),200,'Salud local');
 assert.equal(h.deploymentSha,process.env.RAILWAY_GIT_COMMIT_SHA);
 const web=await req('/api/auth/login',{body:{email,password}});
 ensure(web,200,'Login web');
 assert.match(web.r.headers.get('set-cookie')??'',/auth_token=.*HttpOnly/i);
 const m='/api/mobile/v1/auth/';
 const signed=ensure(await req(m+'login',{body:{email,password}}),200,'Login móvil');
 assert.equal(signed.user.userId,'ba-image-fixture');
 ensure(await req(m+'me',{token:signed.accessToken.token}),200,'Sesión móvil');
 const rotated=ensure(await req(m+'refresh',{body:{refreshToken:signed.refreshToken.token}}),200,'Renovación móvil');
 assert.notEqual(rotated.accessToken.token,signed.accessToken.token);
 ensure(await req(m+'logout',{method:'POST',token:rotated.accessToken.token}),200,'Logout móvil');
 ensure(await req(m+'me',{token:rotated.accessToken.token}),401,'Sesión cerrada');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
JS
docker rm -f -v "$app" "$db" >/dev/null
docker network rm "$net" >/dev/null
trap - EXIT
echo 'Se eliminaron contenedores, volumen temporal y red de prueba.'
