FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
    age awscli ca-certificates openssl libdigest-sha-perl \
    && rm -rf /var/lib/apt/lists/*
COPY run.sh verify.sh test.sh /opt/backup/
USER postgres
ENTRYPOINT ["bash", "/opt/backup/run.sh"]
